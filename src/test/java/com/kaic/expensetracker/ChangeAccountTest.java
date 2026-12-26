package com.kaic.expensetracker;

import com.kaic.expensetracker.controller.ExpenseController;
import com.kaic.expensetracker.controller.RecurringController;
import com.kaic.expensetracker.model.Account;
import com.kaic.expensetracker.model.AccountType;
import com.kaic.expensetracker.model.ExpenseStatus;
import com.kaic.expensetracker.model.TransactionType;
import com.kaic.expensetracker.service.AccountService;
import com.kaic.expensetracker.service.ExpenseService;
import com.kaic.expensetracker.service.PaymentMethodService;
import com.kaic.expensetracker.service.RecurringService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.YearMonth;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/** Paying from another account, and moving the payments still to come from one account to another. */
@SpringBootTest
class ChangeAccountTest {

    @Autowired private ExpenseController expenses;
    @Autowired private RecurringController recurring;
    @Autowired private ExpenseService expenseService;
    @Autowired private RecurringService recurringService;
    @Autowired private AccountService accountService;
    @Autowired private PaymentMethodService paymentMethods;

    private Account from, to, usd;

    @BeforeEach
    void setUp() {
        clean();
        from = accountService.findOrCreate("Banco velho", AccountType.CHECKING, "#E53935");
        to = accountService.findOrCreate("Banco novo", AccountType.CHECKING, "#8E24AA");
        usd = accountService.findAll().stream().filter(x -> x.getName().equals("Conta em dólar")).findFirst().orElseGet(this::dollars);
    }

    private Account dollars() {
        return accountService.create(new AccountService.Draft("Conta em dólar", AccountType.CHECKING, null, null, BigDecimal.ZERO, null, false,
                null, null, false, "USD"));
    }

    @AfterEach
    void clean() {
        expenseService.deleteAll();
        recurringService.findAll().forEach(r -> recurringService.delete(r.getId()));
    }

    private Long bill(ExpenseStatus status) {
        return expenses.create(new ExpenseController.ExpenseRequest("Luz", null, new BigDecimal("100"), LocalDate.now(),
                TransactionType.EXPENSE, null, from.getId(), null, status, null)).getBody().id();
    }

    private Long rule(String name, Account account, YearMonth start) {
        return recurringService.create(new RecurringService.Draft(name, TransactionType.EXPENSE, new BigDecimal("50"), false, 28,
                account.getId(), null, null, true, start.toString(), null)).getId();
    }

    private static RecurringController.BatchRequest move(List<Long> ids, Account account) {
        return new RecurringController.BatchRequest(ids, "SET_ACCOUNT", null, account.getId(), null);
    }

    @Test
    void aPendingTransactionIsPaidFromTheChosenAccountMethodAndAmount() {
        Long method = paymentMethods.findAll().get(0).getId();
        var paid = expenses.pay(bill(ExpenseStatus.PENDING),
                new ExpenseController.PayRequest(LocalDate.now(), new BigDecimal("103.5"), to.getId(), method));
        assertEquals(ExpenseStatus.PAID, paid.status());
        assertEquals(new BigDecimal("103.50"), paid.amount());
        assertEquals(to.getId(), paid.accountId());
        assertEquals(method, paid.paymentMethodId());
    }

    @Test
    void anAccountInAnotherCurrencyIsRefusedAndNothingChanges() {
        Long id = bill(ExpenseStatus.PENDING);
        assertThrows(ResponseStatusException.class, () -> expenses.pay(id, new ExpenseController.PayRequest(null, null, usd.getId(), null)));
        assertEquals(ExpenseStatus.PENDING, expenses.getById(id).status());
        assertEquals(from.getId(), expenses.pay(id, null).accountId()); // nothing asked: everything stays
    }

    @Test
    void payingSeveralOnlyMovesThePendingOnes() {
        Long pending = bill(ExpenseStatus.PENDING), paid = bill(ExpenseStatus.PAID);
        assertEquals(1, expenses.batch(new ExpenseController.BatchRequest(List.of(pending, paid), "MARK_PAID", null, to.getId(), null, null)).get("count"));
        assertEquals(to.getId(), expenses.getById(pending).accountId());
        assertEquals(from.getId(), expenses.getById(paid).accountId());
    }

    @Test
    void movingTheRulesChangesWhatIsStillToPayAndKeepsWhatWasPaid() {
        YearMonth now = YearMonth.now(), last = now.minusMonths(1);
        Long a = rule("Aluguel", from, last), b = rule("Internet", from, now);
        Long paid = recurring.occurrences(last).get(0).id();
        recurring.pay(paid, null);

        assertEquals(2, recurring.batch(move(List.of(a, b), to)).get("count"));

        assertEquals(from.getId(), recurring.occurrences(last).get(0).accountId());
        assertTrue(recurring.occurrences(now).stream().allMatch(o -> o.accountId().equals(to.getId())));
        assertEquals(to.getId(), recurring.occurrenceFor(a, now.plusMonths(1)).accountId());
    }

    @Test
    void movingTheRulesIsAllOrNothing() {
        Long a = rule("Aluguel", from, YearMonth.now()), b = rule("Hosting", usd, YearMonth.now());
        assertThrows(ResponseStatusException.class, () -> recurring.batch(move(List.of(a, b), to)));
        assertEquals(from.getId(), recurringService.getOrThrow(a).getAccount().getId());
        assertThrows(ResponseStatusException.class, () -> recurring.batch(move(List.of(), to)));
    }

    @Test
    void theMethodCanBeChangedOrCleared() {
        Long a = rule("Aluguel", from, YearMonth.now());
        Long method = paymentMethods.findAll().get(0).getId();
        recurring.batch(new RecurringController.BatchRequest(List.of(a), "SET_PAYMENT_METHOD", null, null, method));
        assertEquals(method, recurring.getAll().get(0).paymentMethodId());
        recurring.batch(new RecurringController.BatchRequest(List.of(a), "SET_PAYMENT_METHOD", null, null, null));
        assertNull(recurring.getAll().get(0).paymentMethodId());
    }

    @Test
    void onlyOneMonthMayUseAnotherAccountMethodAndCategory() {
        YearMonth now = YearMonth.now();
        Long a = rule("Aluguel", from, now), method = paymentMethods.findAll().get(0).getId();
        Long id = recurring.occurrences(now).get(0).id();
        recurring.batchOccurrences(move(List.of(id), to));
        recurring.batchOccurrences(new RecurringController.BatchRequest(List.of(id), "SET_PAYMENT_METHOD", null, null, method));

        assertEquals(to.getId(), recurring.occurrences(now).get(0).accountId());
        assertEquals(from.getId(), recurring.occurrenceFor(a, now.plusMonths(1)).accountId());
        assertThrows(ResponseStatusException.class, () -> recurring.batchOccurrences(move(List.of(id), usd)));
        assertThrows(ResponseStatusException.class, () -> accountService.delete(to.getId()));

        var paid = recurring.pay(id, null);
        assertEquals(to.getId(), expenses.getById(paid.expenseId()).accountId());
        assertEquals(method, expenses.getById(paid.expenseId()).paymentMethodId());
    }

    @Test
    void changingTheRuleAlsoMovesTheMonthThatHadItsOwnAccount() {
        YearMonth now = YearMonth.now();
        Long a = rule("Aluguel", usd, now);
        Account other = accountService.findAll().stream().filter(x -> x.getName().equals("Dólar 2")).findFirst().orElseGet(() ->
                accountService.create(new AccountService.Draft("Dólar 2", AccountType.CHECKING, null, null, BigDecimal.ZERO, null, false, null, null, false, "USD")));
        Long id = recurring.occurrences(now).get(0).id();
        recurring.batchOccurrences(move(List.of(id), other));
        assertEquals(other.getId(), recurring.occurrences(now).get(0).accountId());
        recurring.batch(move(List.of(a), usd));
        assertEquals(usd.getId(), recurring.occurrences(now).get(0).accountId());
    }
}
