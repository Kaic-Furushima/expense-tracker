package com.kaic.expensetracker;

import com.kaic.expensetracker.model.Account;
import com.kaic.expensetracker.model.Category;
import com.kaic.expensetracker.model.TransactionType;
import com.kaic.expensetracker.model.WishItem;
import com.kaic.expensetracker.service.AccountService;
import com.kaic.expensetracker.service.CategoryService;
import com.kaic.expensetracker.service.WishService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** The optional category of a wish list item. */
@SpringBootTest
@Transactional
class WishCategoryTest {

    @Autowired
    private WishService wishes;

    @Autowired
    private CategoryService categories;

    @Autowired
    private AccountService accounts;

    private WishService.Draft draft(String name, Long categoryId) {
        return new WishService.Draft(name, null, null, null, null, null, categoryId);
    }

    @Test
    void categoryIsKeptChangedByThePurchaseAndDetachedOnDelete() {
        Category first = categories.findOrCreate("Desejo A", null, "#111111");
        Category second = categories.findOrCreate("Desejo B", null, "#222222");
        Account account = accounts.findAll().get(0);

        WishItem item = wishes.create(draft("Fone", first.getId()));
        assertEquals(first.getId(), wishes.getOrThrow(item.getId()).getCategory().getId());

        wishes.buy(item.getId(), new WishService.Purchase(BigDecimal.TEN, null, account.getId(), null, second.getId(), false));
        assertEquals(second.getId(), wishes.getOrThrow(item.getId()).getCategory().getId());

        categories.delete(second.getId());
        assertNull(wishes.getOrThrow(item.getId()).getCategory());
    }

    @Test
    void incomeCategoryIsRefused() {
        Category income = categories.findOrCreate("Desejo C", null, "#333333", TransactionType.INCOME);
        assertThrows(ResponseStatusException.class, () -> wishes.create(draft("Fone", income.getId())));
    }
}
