package com.kaic.expensetracker;

import com.kaic.expensetracker.controller.ExpenseController;
import com.kaic.expensetracker.model.Category;
import com.kaic.expensetracker.model.Expense;
import com.kaic.expensetracker.model.TransactionType;
import com.kaic.expensetracker.model.WishItem;
import com.kaic.expensetracker.service.AccountService;
import com.kaic.expensetracker.service.CategoryService;
import com.kaic.expensetracker.service.ExpenseService;
import com.kaic.expensetracker.service.RecurringService;
import com.kaic.expensetracker.service.WishService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** An income category never ends up in an expense (or the other way round), whatever the way in. */
@SpringBootTest
@Transactional
class CategoryKindEverywhereTest {

    @Autowired private CategoryService categories;
    @Autowired private ExpenseService expenses;
    @Autowired private ExpenseController controller;
    @Autowired private RecurringService recurring;
    @Autowired private WishService wishes;
    @Autowired private AccountService accounts;

    private static void refused(Executable action) {
        assertEquals(400, assertThrows(ResponseStatusException.class, action).getStatusCode().value());
    }

    private RecurringService.Draft rule(Category category) {
        return new RecurringService.Draft("Regra", TransactionType.EXPENSE, BigDecimal.TEN, false, 5, null, null, category.getId(),
                false, null, null);
    }

    @Test
    void theWrongKindIsRefused() {
        Category income = categories.create("Entrada tipo", null, null, null, TransactionType.INCOME);
        Category expense = categories.create("Saida tipo", null, null, null, TransactionType.EXPENSE);
        Expense e = new Expense();
        e.setName("Mercado");
        e.setAmount(BigDecimal.TEN);
        e.setDate(LocalDate.of(2026, 5, 1));
        e.setType(TransactionType.EXPENSE);
        e.setAccount(accounts.defaultAccount());
        Long id = expenses.save(e).getId();

        refused(() -> controller.batch(new ExpenseController.BatchRequest(List.of(id), "SET_CATEGORY", income.getId(), null, null, null)));
        controller.batch(new ExpenseController.BatchRequest(List.of(id), "SET_CATEGORY", expense.getId(), null, null, null));
        assertEquals(expense.getId(), expenses.findById(id).orElseThrow().getCategory().getId());
        refused(() -> controller.batch(new ExpenseController.BatchRequest(List.of(id), "SET_ACCOUNT", null, null, null, null)));

        refused(() -> recurring.create(rule(income)));
        recurring.create(rule(expense));

        WishItem item = wishes.create(new WishService.Draft("Fone", null, null, null, null));
        refused(() -> wishes.buy(item.getId(), new WishService.Purchase(BigDecimal.TEN, null, accounts.defaultAccount().getId(), null, income.getId(), false)));
    }

    @Test
    void installmentPlansFollowTheSameLimitsAsOneTransaction() {
        Expense e = new Expense();
        e.setName("Parcelado");
        e.setAmount(BigDecimal.TEN);
        e.setAccount(accounts.defaultAccount());
        var ok = new ExpenseService.Slot(LocalDate.of(2026, 5, 1), null, null);
        refused(() -> expenses.saveInstallments(e, List.of(ok, new ExpenseService.Slot(LocalDate.of(9999, 5, 1), null, null))));
        refused(() -> expenses.saveInstallments(e, List.of(ok, new ExpenseService.Slot(LocalDate.of(2026, 6, 1), null, new BigDecimal("99999999999")))));
    }
}
