package com.kaic.expensetracker.service;

import com.kaic.expensetracker.model.Category;
import com.kaic.expensetracker.model.Expense;
import com.kaic.expensetracker.model.OccurrenceStatus;
import com.kaic.expensetracker.model.RecurringOccurrence;
import com.kaic.expensetracker.model.RecurringPayment;
import com.kaic.expensetracker.model.TransactionType;
import com.kaic.expensetracker.repository.RecurringOccurrenceRepository;
import com.kaic.expensetracker.repository.RecurringPaymentRepository;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

/**
 * Recurring payments: a rule (name, amount, day of the month) plus one occurrence per month. An occurrence stays
 * pending until it is paid, either by the user ("pay now", even before the due date) or automatically when the
 * {@code autoPayRecurring} setting is on.
 */
@Service
@Transactional(readOnly = true)
public class RecurringService {

    /** Automatic payment only catches up the current and the previous month; older ones ask for confirmation. */
    private static final int AUTO_PAY_LOOKBACK_MONTHS = 1;

    private final RecurringPaymentRepository payments;
    private final RecurringOccurrenceRepository occurrences;
    private final ExpenseService expenseService;
    private final AccountService accountService;
    private final PaymentMethodService paymentMethodService;
    private final CategoryService categoryService;
    private final SettingsService settings;
    private final Clock clock;

    public RecurringService(RecurringPaymentRepository payments, RecurringOccurrenceRepository occurrences,
                            ExpenseService expenseService, AccountService accountService,
                            PaymentMethodService paymentMethodService, CategoryService categoryService,
                            SettingsService settings, Clock clock) {
        this.clock = clock;
        this.payments = payments;
        this.occurrences = occurrences;
        this.expenseService = expenseService;
        this.accountService = accountService;
        this.paymentMethodService = paymentMethodService;
        this.categoryService = categoryService;
        this.settings = settings;
    }

    /** Fields of a recurring payment, as typed by the user. */
    public record Draft(String name, TransactionType type, BigDecimal amount, boolean variableAmount, int dayOfMonth,
                        Long accountId, Long paymentMethodId, Long categoryId,
                        boolean active, String startMonth, String endMonth, boolean autoPay, int everyMonths) {
        public Draft(String name, TransactionType type, BigDecimal amount, boolean variableAmount, int dayOfMonth,
                     Long accountId, Long paymentMethodId, Long categoryId,
                     boolean active, String startMonth, String endMonth, boolean autoPay) {
            this(name, type, amount, variableAmount, dayOfMonth, accountId, paymentMethodId, categoryId, active, startMonth, endMonth, autoPay, 1);
        }

        public Draft(String name, TransactionType type, BigDecimal amount, boolean variableAmount, int dayOfMonth,
                     Long accountId, Long paymentMethodId, Long categoryId,
                     boolean active, String startMonth, String endMonth) {
            this(name, type, amount, variableAmount, dayOfMonth, accountId, paymentMethodId, categoryId, active, startMonth, endMonth, false, 1);
        }
    }

    public List<RecurringPayment> findAll() {
        return payments.findAllByOrderByNameAsc();
    }

    public RecurringPayment getOrThrow(Long id) {
        return payments.findById(id).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Pagamento recorrente não encontrado: " + id));
    }

    @Transactional
    public RecurringPayment create(Draft draft) {
        ScheduleLock.hold();
        RecurringPayment payment = new RecurringPayment();
        apply(payment, draft);
        RecurringPayment saved = payments.save(payment);
        sync();
        return saved;
    }

    @Transactional
    public RecurringPayment update(Long id, Draft draft) {
        ScheduleLock.hold();
        RecurringPayment payment = getOrThrow(id);
        apply(payment, draft);
        RecurringPayment saved = payments.save(payment);
        // Moving the start month later removes every occurrence before it; the transactions they created (for example
        // paid automatically on creation) go to the trash, so the amounts leave the balance.
        occurrences.findByRecurring(saved).stream()
                .filter(o -> o.getExpense() != null && o.getMonth().compareTo(saved.getStartMonth()) < 0)
                .map(o -> o.getExpense().getId())
                .toList()
                .forEach(expenseService::deleteById);
        occurrences.findByRecurring(saved).stream()
                .filter(o -> o.getMonth().compareTo(saved.getStartMonth()) < 0)
                .forEach(occurrences::delete);
        // A new start month, end month or interval also drops the pending ones that no longer fall on the schedule.
        occurrences.findByRecurring(saved).stream()
                .filter(o -> o.getStatus() == OccurrenceStatus.PENDING && (!saved.hits(YearMonth.parse(o.getMonth()))
                        || (saved.getEndMonth() != null && o.getMonth().compareTo(saved.getEndMonth()) > 0)))
                .forEach(occurrences::delete);
        // A new amount only applies from now on: pending occurrences follow the rule, paid ones keep their value.
        occurrences.findByRecurring(saved).stream()
                .filter(o -> o.getStatus() == OccurrenceStatus.PENDING)
                .forEach(o -> {
                    o.setAmount(saved.isVariableAmount() ? null : saved.getAmount());
                    o.setDueDate(dueDate(YearMonth.parse(o.getMonth()), saved.getDayOfMonth()));
                });
        sync();
        return saved;
    }

    /**
     * Changes the account, payment method or category of several rules at once. It counts for the payments not made yet and
     * the next ones (they follow the rule); what was already paid stays as it was. The new account must be of the same currency.
     */
    @Transactional
    public int batch(List<Long> ids, String action, Long categoryId, Long accountId, Long paymentMethodId) {
        ScheduleLock.hold();
        if (ids == null || ids.isEmpty() || ids.size() > ExpenseService.MAX_BATCH) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Selecione de 1 a 500 pagamentos recorrentes.");
        }
        List<RecurringPayment> rules = ids.stream().map(this::getOrThrow).toList();
        switch (action == null ? "" : action.toUpperCase()) {
            case "SET_ACCOUNT" -> {
                if (accountId == null) {
                    throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Informe a conta.");
                }
                var account = accountService.getOrThrow(accountId);
                rules.forEach(r -> accountService.requireSameCurrency(r.getAccount(), account));
                rules.forEach(r -> r.setAccount(account));
            }
            case "SET_PAYMENT_METHOD" -> {
                var method = paymentMethodId == null ? null : paymentMethodService.getOrThrow(paymentMethodId);
                rules.forEach(r -> r.setPaymentMethod(method));
            }
            case "SET_CATEGORY" -> {
                Category category = categoryId == null ? null : categoryService.getOrThrow(categoryId);
                rules.forEach(r -> categoryService.requireKind(category, r.getType()));
                rules.forEach(r -> r.setCategory(category));
            }
            default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Ação desconhecida: " + action);
        }
        payments.saveAll(rules);
        // a pending occurrence that had its own value follows the rule again
        rules.forEach(r -> occurrences.findByRecurring(r).stream().filter(o -> o.getStatus() == OccurrenceStatus.PENDING).forEach(o -> {
            switch (action.toUpperCase()) {
                case "SET_ACCOUNT" -> o.setOwnAccount(null);
                case "SET_PAYMENT_METHOD" -> o.setOwnPaymentMethod(null);
                default -> o.setOwnCategory(null);
            }
        }));
        return rules.size();
    }

    /**
     * Changes the account, payment method or category of these occurrences only; the other months keep following the rule. Null
     * follows the rule again. The ones already paid are left alone (their transaction is what can be edited).
     */
    @Transactional
    public int batchOccurrences(List<Long> ids, String action, Long categoryId, Long accountId, Long paymentMethodId) {
        ScheduleLock.hold();
        if (ids == null || ids.isEmpty() || ids.size() > ExpenseService.MAX_BATCH) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Selecione de 1 a 500 pagamentos recorrentes.");
        }
        List<RecurringOccurrence> open = ids.stream().map(this::getOccurrence).filter(o -> o.getStatus() != OccurrenceStatus.PAID).toList();
        switch (action == null ? "" : action.toUpperCase()) {
            case "SET_ACCOUNT" -> {
                var account = accountId == null ? null : accountService.getOrThrow(accountId);
                if (account != null) {
                    open.forEach(o -> accountService.requireSameCurrency(o.account(), account));
                }
                open.forEach(o -> o.setOwnAccount(account));
            }
            case "SET_PAYMENT_METHOD" -> {
                var method = paymentMethodId == null ? null : paymentMethodService.getOrThrow(paymentMethodId);
                open.forEach(o -> o.setOwnPaymentMethod(method));
            }
            case "SET_CATEGORY" -> {
                Category category = categoryId == null ? null : categoryService.getOrThrow(categoryId);
                open.forEach(o -> categoryService.requireKind(category, o.getRecurring().getType()));
                open.forEach(o -> o.setOwnCategory(category));
            }
            default -> throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Ação desconhecida: " + action);
        }
        occurrences.saveAll(open);
        return open.size();
    }

    /** How many live transactions this rule has created (paid occurrences whose transaction is not in the trash). */
    public long createdCount(RecurringPayment payment) {
        return occurrences.countByRecurringAndExpenseIsNotNull(payment);
    }

    /** Deleting the rule removes its occurrences; transactions already created from them stay. */
    @Transactional
    public void delete(Long id) {
        delete(id, false);
    }

    /**
     * Deletes the rule and its occurrences. With {@code withTransactions}, the transactions it already created also go
     * to the trash, so their amounts leave the balance (otherwise they stay as ordinary transactions).
     */
    @Transactional
    public void delete(Long id, boolean withTransactions) {
        ScheduleLock.hold();
        getOrThrow(id);
        if (withTransactions) {
            List<Long> created = occurrences.findByRecurring(getOrThrow(id)).stream()
                    .filter(o -> o.getExpense() != null)
                    .map(o -> o.getExpense().getId())
                    .toList();
            created.forEach(expenseService::deleteById);
        }
        RecurringPayment payment = getOrThrow(id);
        occurrences.deleteByRecurring(payment);
        payments.delete(payment);
    }

    /** Occurrences of one month (creating the missing ones first). */
    @Transactional
    public List<RecurringOccurrence> occurrencesOf(YearMonth month) {
        sync();
        return occurrences.findByMonthOrderByDueDateAscIdAsc(month.toString());
    }

    /**
     * The occurrence of a rule in a month, created now if it does not exist yet: lets a payment of a month still to
     * come be paid (or skipped) ahead of time, for example on the 26th for one due on the 1st of next month.
     */
    @Transactional
    public RecurringOccurrence occurrenceFor(Long recurringId, YearMonth month) {
        ScheduleLock.hold();
        RecurringPayment payment = getOrThrow(recurringId);
        if (!payment.isActive() || month.isBefore(payment.start()) || (payment.end() != null && month.isAfter(payment.end()))
                || !payment.hits(month)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Este pagamento não acontece neste mês.");
        }
        return occurrences.findFirstByRecurringAndMonth(payment, month.toString()).orElseGet(() -> {
            RecurringOccurrence occurrence = new RecurringOccurrence();
            occurrence.setRecurring(payment);
            occurrence.setMonth(month.toString());
            occurrence.setDueDate(dueDate(month, payment.getDayOfMonth()));
            occurrence.setAmount(payment.isVariableAmount() ? null : payment.getAmount());
            return occurrences.save(occurrence);
        });
    }

    /**
     * Creates the occurrences that are missing from each rule's start up to the current month and, when automatic
     * payment is on, pays the ones that are due. Safe to call repeatedly (and after the app was closed for days).
     */
    @Transactional
    public void sync() {
        ScheduleLock.hold();
        YearMonth now = YearMonth.now(clock);
        LocalDate today = LocalDate.now(clock);

        for (RecurringPayment payment : payments.findByActiveTrue()) {
            YearMonth last = payment.end() == null || payment.end().isAfter(now) ? now : payment.end();
            for (YearMonth m = payment.start(); !m.isAfter(last); m = m.plusMonths(1)) {
                if (payment.hits(m) && !occurrences.existsByRecurringAndMonth(payment, m.toString())) {
                    RecurringOccurrence occurrence = new RecurringOccurrence();
                    occurrence.setRecurring(payment);
                    occurrence.setMonth(m.toString());
                    occurrence.setDueDate(dueDate(m, payment.getDayOfMonth()));
                    occurrence.setAmount(payment.isVariableAmount() ? null : payment.getAmount());
                    occurrences.save(occurrence);
                }
            }
        }

        {
            YearMonth oldest = now.minusMonths(AUTO_PAY_LOOKBACK_MONTHS);
            for (RecurringOccurrence o : occurrences.findByStatusAndDueDateLessThanEqual(OccurrenceStatus.PENDING, today)) {
                RecurringPayment p = o.getRecurring();
                boolean recent = !YearMonth.parse(o.getMonth()).isBefore(oldest);
                // a pending occurrence that carries a paid date was undone by the user: it stays overdue until paid by hand
                if (p.isActive() && p.isAutoPay() && !p.isVariableAmount() && recent && o.getPaidDate() == null) {
                    pay(o, o.getDueDate(), null, null, null);
                }
            }
        }
    }

    /**
     * Pays an occurrence now or on a chosen date (for example the 28th for a payment due on the 30th).
     * Variable payments need an amount.
     */
    @Transactional
    public RecurringOccurrence pay(Long occurrenceId, LocalDate date, BigDecimal amount, Long accountId,
                                   Long paymentMethodId) {
        ScheduleLock.hold();
        RecurringOccurrence occurrence = getOccurrence(occurrenceId);
        if (occurrence.getStatus() == OccurrenceStatus.PAID) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Este pagamento já foi feito.");
        }
        return pay(occurrence, date == null ? LocalDate.now(clock) : date, amount, accountId, paymentMethodId);
    }

    @Transactional
    public RecurringOccurrence skip(Long occurrenceId) {
        ScheduleLock.hold();
        RecurringOccurrence occurrence = getOccurrence(occurrenceId);
        if (occurrence.getStatus() == OccurrenceStatus.PAID) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Este pagamento já foi feito.");
        }
        occurrence.setStatus(OccurrenceStatus.SKIPPED);
        return occurrences.save(occurrence);
    }

    /**
     * Takes a payment back: its transaction goes to the trash (so the amount leaves the balance) and the occurrence is
     * pending again (overdue, if the due date has passed). If automatic payment is on and it is already due, it would be
     * paid again at once, so it is marked to be left alone: it keeps the day it was undone as a "paid date" while
     * pending, which automatic payment reads as "do not pay this one" (nothing is shown as paid).
     */
    @Transactional
    public RecurringOccurrence unpay(Long occurrenceId) {
        ScheduleLock.hold();
        RecurringOccurrence occurrence = getOccurrence(occurrenceId);
        if (occurrence.getStatus() != OccurrenceStatus.PAID) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Este pagamento ainda não foi feito.");
        }
        RecurringPayment rule = occurrence.getRecurring();
        Expense expense = occurrence.getExpense();
        // the due date follows the rule as it is now (the day may have been changed after this one was paid)
        LocalDate due = dueDate(YearMonth.parse(occurrence.getMonth()), rule.getDayOfMonth());
        LocalDate today = LocalDate.now(clock);
        boolean paidAgain = rule.isAutoPay() && rule.isActive() && !rule.isVariableAmount() && !due.isAfter(today);
        occurrence.setDueDate(due);
        occurrence.setStatus(OccurrenceStatus.PENDING);
        occurrence.setPaidDate(paidAgain ? today : null);
        occurrence.setExpense(null);
        occurrence.setAmount(rule.isVariableAmount() ? null : rule.getAmount());
        occurrences.save(occurrence);
        if (expense != null) {
            expenseService.deleteById(expense.getId());
        }
        return getOccurrence(occurrenceId);
    }

    @Transactional
    public RecurringOccurrence reopen(Long occurrenceId) {
        ScheduleLock.hold();
        RecurringOccurrence occurrence = getOccurrence(occurrenceId);
        if (occurrence.getStatus() != OccurrenceStatus.SKIPPED) {
            throw new ResponseStatusException(HttpStatus.CONFLICT, "Só é possível reabrir um pagamento pulado.");
        }
        occurrence.setStatus(OccurrenceStatus.PENDING);
        return occurrences.save(occurrence);
    }

    private RecurringOccurrence pay(RecurringOccurrence occurrence, LocalDate date, BigDecimal amount,
                                    Long accountId, Long paymentMethodId) {
        RecurringPayment rule = occurrence.getRecurring();
        BigDecimal value = amount != null ? amount : occurrence.getAmount() != null ? occurrence.getAmount() : rule.getAmount();
        if (value == null || value.signum() <= 0) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Informe o valor deste pagamento.");
        }
        Expense expense = new Expense();
        expense.setName(rule.getName());
        expense.setDescription("Pagamento recorrente");
        expense.setAmount(value.setScale(2, RoundingMode.HALF_UP));
        expense.setDate(date);
        expense.setType(rule.getType());
        expense.setCategory(occurrence.category());
        expense.setAccount(accountId == null ? occurrence.account() : accountService.getOrThrow(accountId));
        expense.setPaymentMethod(paymentMethodId == null ? occurrence.paymentMethod() : paymentMethodService.getOrThrow(paymentMethodId));
        Expense saved = expenseService.save(expense);

        occurrence.setStatus(OccurrenceStatus.PAID);
        occurrence.setPaidDate(date);
        occurrence.setAmount(saved.getAmount());
        occurrence.setExpense(saved);
        return occurrences.save(occurrence);
    }

    private RecurringOccurrence getOccurrence(Long id) {
        return occurrences.findById(id).orElseThrow(() ->
                new ResponseStatusException(HttpStatus.NOT_FOUND, "Ocorrência não encontrada: " + id));
    }

    /** Day 30 or 31 in a shorter month falls on the last day of that month. */
    public static LocalDate dueDate(YearMonth month, int dayOfMonth) {
        return month.atDay(Math.min(dayOfMonth, month.lengthOfMonth()));
    }

    private void apply(RecurringPayment payment, Draft d) {
        if (d.name() == null || d.name().isBlank()) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Informe o nome do pagamento.");
        }
        if (d.dayOfMonth() < 1 || d.dayOfMonth() > 31) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "O dia do mês deve estar entre 1 e 31.");
        }
        if (!d.variableAmount() && (d.amount() == null || d.amount().signum() <= 0)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Informe o valor ou marque como variável.");
        }
        YearMonth start = d.startMonth() == null || d.startMonth().isBlank() ? YearMonth.now(clock) : parseMonth(d.startMonth());
        YearMonth end = d.endMonth() == null || d.endMonth().isBlank() ? null : parseMonth(d.endMonth());
        if (end != null && end.isBefore(start)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "O mês final não pode ser anterior ao inicial.");
        }
        payment.setName(d.name().trim());
        payment.setType(d.type() == null ? TransactionType.EXPENSE : d.type());
        payment.setVariableAmount(d.variableAmount());
        payment.setAmount(d.variableAmount() ? null : d.amount().setScale(2, RoundingMode.HALF_UP));
        payment.setDayOfMonth(d.dayOfMonth());
        payment.setAccount(d.accountId() == null ? accountService.defaultAccount() : accountService.getOrThrow(d.accountId()));
        payment.setPaymentMethod(d.paymentMethodId() == null ? null : paymentMethodService.getOrThrow(d.paymentMethodId()));
        Category category = d.categoryId() == null ? null : categoryService.getOrThrow(d.categoryId());
        categoryService.requireKind(category, payment.getType());
        payment.setCategory(category);
        payment.setActive(d.active());
        payment.setAutoPay(d.autoPay() && !d.variableAmount());
        payment.setEveryMonths(Math.min(Math.max(d.everyMonths(), 1), 120));
        payment.setStartMonth(start.toString());
        payment.setEndMonth(end == null ? null : end.toString());
    }

    private static YearMonth parseMonth(String text) {
        try {
            return YearMonth.parse(text);
        } catch (RuntimeException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "Mês inválido: " + text + " (use aaaa-mm).");
        }
    }
}
