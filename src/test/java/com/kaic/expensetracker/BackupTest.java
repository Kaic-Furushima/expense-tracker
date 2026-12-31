package com.kaic.expensetracker;

import com.kaic.expensetracker.model.Expense;
import com.kaic.expensetracker.profile.ProfileService;
import com.kaic.expensetracker.service.AccountService;
import com.kaic.expensetracker.service.BackupService;
import com.kaic.expensetracker.service.ExpenseService;
import com.kaic.expensetracker.service.SettingsService;
import com.kaic.expensetracker.service.TrashService;
import com.kaic.expensetracker.service.TrashSnapshotService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest
class BackupTest {

    @Autowired private BackupService backupService;
    @Autowired private ExpenseService expenseService;
    @Autowired private AccountService accountService;
    @Autowired private TrashService trashService;
    @Autowired private SettingsService settings;
    @Autowired private TrashSnapshotService trashEverything;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ProfileService profiles;
    @Autowired private PlatformTransactionManager transactions;

    @BeforeEach
    void setUp() {
        expenseService.deleteAll();
        trashService.empty();
    }

    /** The restored files bring accounts and recurring payments of their own: the other test classes share this database. */
    @AfterEach
    void leaveACleanDatabase() {
        trashEverything.trashEverything();
        trashService.empty();
    }

    private void spend(String name) {
        Expense e = new Expense();
        e.setName(name);
        e.setAmount(new BigDecimal("12.34"));
        e.setDate(LocalDate.of(2026, 4, 1));
        e.setAccount(accountService.defaultAccount());
        expenseService.save(e);
    }

    private boolean has(String name) {
        return expenseService.findAll().stream().anyMatch(e -> e.getName().equals(name));
    }

    private List<BackupService.BackupInfo> automaticBackups() {
        return backupService.list().stream().filter(b -> b.name().endsWith("-auto.sql")).toList();
    }

    @Test
    void automaticBackupIsOffByDefaultAndIsMadeOncePerDay() {
        settings.remove(SettingsService.AUTO_BACKUP);
        automaticBackups().forEach(b -> backupService.delete(b.name()));

        backupService.automaticIfDue();
        assertEquals(0, automaticBackups().size(), "desligado por padrão: nada é copiado");

        settings.setBoolean(SettingsService.AUTO_BACKUP, true);
        backupService.automaticIfDue();
        backupService.automaticIfDue();
        assertEquals(1, automaticBackups().size(), "uma cópia por dia, não uma a cada verificação");

        settings.remove(SettingsService.AUTO_BACKUP);
    }

    @Test
    void backupsFromTheSameSecondKeepBothVersions() {
        Clock clock = Clock.fixed(Instant.parse("2026-02-01T10:11:12Z"), ZoneOffset.UTC);
        BackupService backups = new BackupService(jdbc, profiles, settings, transactions, clock);
        spend("Primeira versao");
        BackupService.BackupInfo first = backups.create();
        BackupService.BackupInfo second = first;
        try {
            String original = backups.read(first.name());
            spend("Segunda versao");
            second = backups.create();

            assertEquals("backup-20260201-101112.sql", first.name());
            assertEquals("backup-20260201-101112-2.sql", second.name());
            assertEquals(original, backups.read(first.name()));
            assertTrue(backups.read(second.name()).contains("Segunda versao"));
            List<String> names = backups.list().stream().map(BackupService.BackupInfo::name).toList();
            assertTrue(names.containsAll(List.of(first.name(), second.name())));
        } finally {
            backups.delete(first.name());
            backups.delete(second.name());
        }
    }

    @Test
    void restoringABackupBringsBackTheDataAsItWas() {
        spend("Antes do backup");
        BackupService.BackupInfo backup = backupService.create();
        assertTrue(backup.sizeBytes() > 0);
        assertTrue(backupService.list().stream().anyMatch(b -> b.name().equals(backup.name())));

        expenseService.deleteAll();
        trashService.empty();
        spend("Depois do backup");
        assertFalse(has("Antes do backup"));

        backupService.restoreSaved(backup.name());

        assertTrue(has("Antes do backup"));
        assertFalse(has("Depois do backup"));
        // the app keeps working after the restore, and a safety copy of what was there before was kept
        spend("Depois da restauracao");
        assertTrue(has("Depois da restauracao"));
        assertTrue(backupService.list().stream().anyMatch(b -> b.name().endsWith("-antes-de-restaurar.sql")));
    }

    @Test
    void aBackupFileThePersonPickedCanBeRestoredFromItsText() {
        spend("Do arquivo");
        String text = backupService.read(backupService.create().name());
        expenseService.deleteAll();
        trashService.empty();

        backupService.restoreContent("﻿" + text); // the desktop "save" adds a byte-order mark

        assertTrue(has("Do arquivo"));
    }

    @Test
    void aFileThatIsNotABackupIsRefusedAndTheDataStays() {
        spend("Fica");
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent("isto nao e um backup"));
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent(null));
        // looks like a backup but would run code
        String evil = "CREATE TABLE EXPENSES(ID INT);\nCREATE TABLE ACCOUNTS(ID INT);\nCREATE ALIAS EVIL AS 'void x() {}';";
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent(evil));
        // and one that is valid text but breaks half way: the data must come back
        String broken = "CREATE TABLE EXPENSES(ID INT);\nCREATE TABLE ACCOUNTS(ID INT);\nINSERT INTO NOPE VALUES(1);";
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent(broken));
        assertTrue(has("Fica"));
    }

    private String phoneBackup() throws Exception {
        try (var in = getClass().getResourceAsStream("/mobile-backup.json")) {
            return new String(in.readAllBytes(), StandardCharsets.UTF_8);
        }
    }

    /** mobile-backup.json is the phone's demo data plus a balance correction (see mobile/scripts/make-test-backup.mjs). */
    @Test
    void aBackupMadeOnThePhoneCanBeRestoredOnTheComputer() throws Exception {
        spend("Vai sumir");
        backupService.restoreContent(phoneBackup());

        assertFalse(has("Vai sumir"));
        Map<String, BigDecimal> balances = new java.util.HashMap<>();
        var all = accountService.balances();
        accountService.findAll().forEach(a -> balances.put(a.getName(), all.get(a.getId())));
        assertEquals(0, new BigDecimal("1234.56").compareTo(balances.get("Bradesco")), "a correção de saldo vem junto");
        assertEquals(0, new BigDecimal("9905.10").compareTo(balances.get("Santander")));
        assertEquals(0, new BigDecimal("1200").compareTo(balances.get("Caixinha Nubank")));
        assertTrue(expenseService.findAll().stream().anyMatch(e -> e.isAdjustment()));
        // the ids it kept are still usable: a new record gets a free id, and the app keeps working
        spend("Depois do restore do celular");
        assertTrue(has("Depois do restore do celular"));
        assertTrue(backupService.list().stream().anyMatch(b -> b.name().endsWith("-antes-de-restaurar.sql")));
    }

    @Test
    void aBrokenPhoneBackupLeavesTheDataAsItWas() throws Exception {
        spend("Fica");
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent("{\"app\":\"expense-tracker\",\"tables\":{}}"));
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent("{\"app\":\"outro\",\"tables\":{}}"));
        // points to an account that does not exist: refused after part of it was written, and rolled back
        String dangling = phoneBackup().replaceFirst("\"account_id\":[0-9]+","\"account_id\":99999");
        assertThrows(ResponseStatusException.class, () -> backupService.restoreContent(dangling));
        assertTrue(has("Fica"));
    }

    /** H2 writes long texts (the copy left by "Limpar tudo") through helper statements of its own. */
    @Test
    void aBackupThatHoldsTheTrashCopyOfEverythingCanBeRestored() {
        spend("Antes de limpar");
        trashEverything.trashEverything();
        String text = backupService.read(backupService.create().name());

        backupService.restoreContent(text);

        assertEquals(1, trashService.list().stream().filter(i -> i.kind() == TrashService.Kind.EVERYTHING).count());
        trashService.empty();
    }

    @Test
    void forbiddenCommandsAreFoundWhereverTheyAreAndTextIsNotMistakenForThem() {
        String head = "CREATE TABLE EXPENSES(ID INT);\nCREATE TABLE ACCOUNTS(ID INT);";
        for (String evil : List.of(" CREATE ALIAS EVIL AS 'void x() {}';", "\nCREATE\nALIAS EVIL AS 'void x() {}';",
                "/* x */ CREATE ALIAS EVIL AS 'void x() {}';", "\n-- x\nRUNSCRIPT FROM 'http://x';",
                "\nCREATE TABLE T AS SELECT FILE_READ('c:/x');", "\nINSERT INTO EXPENSES VALUES('aberto")) {
            assertThrows(ResponseStatusException.class, () -> backupService.restoreContent(head + evil), evil);
        }
        spend("Nota; create alias x\ncall y; file_read('z')");
        backupService.restoreContent(backupService.read(backupService.create().name()));
        assertTrue(has("Nota; create alias x\ncall y; file_read('z')"));
    }

    @Test
    void aPhoneBackupReplacesDataWithSubaccountsAndSubcategories() throws Exception {
        Long parent = accountService.defaultAccount().getId();
        jdbc.update("insert into accounts (name, type, initial_balance, archived, parent_id, uuid, updated_at) values ('Parte', 'SAVINGS', 0, false, ?, 'parte-1', current_timestamp)", parent);
        jdbc.update("insert into categories (name, kind, uuid, updated_at) values ('Mae', 'EXPENSE', 'mae-1', current_timestamp)");
        jdbc.update("insert into categories (name, kind, parent_id, uuid, updated_at) values ('Filha', 'EXPENSE', (select id from categories where uuid = 'mae-1'), 'filha-1', current_timestamp)");
        backupService.restoreContent(phoneBackup());
        assertTrue(accountService.findAll().stream().noneMatch(a -> a.getName().equals("Parte")));
    }

    @Test
    void backupNamesCannotEscapeTheFolder() {
        assertThrows(ResponseStatusException.class, () -> backupService.read("../application.properties"));
        assertThrows(ResponseStatusException.class, () -> backupService.read("backup-1.sql"));
        assertThrows(ResponseStatusException.class, () -> backupService.delete("..\\x.sql"));
    }
}
