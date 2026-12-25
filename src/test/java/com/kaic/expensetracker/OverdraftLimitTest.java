package com.kaic.expensetracker;

import com.kaic.expensetracker.model.Account;
import com.kaic.expensetracker.model.AccountType;
import com.kaic.expensetracker.service.AccountService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** The optional overdraft (cheque especial) limit of an account, and a balance below zero. */
@SpringBootTest
@Transactional
class OverdraftLimitTest {

    @Autowired
    private AccountService accounts;

    private AccountService.Draft draft(String name, BigDecimal initial, BigDecimal limit) {
        return new AccountService.Draft(name, AccountType.CHECKING, null, null, initial, null, false, null, null, null, null, limit);
    }

    @Test
    void limitIsKeptKeptByOldClientsAndClearedByZero() {
        Account account = accounts.create(draft("Limite teste A", new BigDecimal("-150.50"), new BigDecimal("1000")));
        assertEquals(0, new BigDecimal("1000").compareTo(account.getOverdraftLimit()));
        assertEquals(0, new BigDecimal("-150.50").compareTo(accounts.balances().get(account.getId())));

        Account kept = accounts.update(account.getId(), draft("Limite teste A", new BigDecimal("-150.50"), null));
        assertEquals(0, new BigDecimal("1000").compareTo(kept.getOverdraftLimit()));

        Account cleared = accounts.update(account.getId(), draft("Limite teste A", new BigDecimal("-150.50"), BigDecimal.ZERO));
        assertNull(cleared.getOverdraftLimit());
    }

    @Test
    void negativeLimitIsRefused() {
        assertThrows(ResponseStatusException.class, () -> accounts.create(draft("Limite teste B", BigDecimal.ZERO, new BigDecimal("-1"))));
    }
}
