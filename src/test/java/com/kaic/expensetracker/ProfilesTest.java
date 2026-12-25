package com.kaic.expensetracker;

import com.kaic.expensetracker.model.Expense;
import com.kaic.expensetracker.profile.ProfileContext;
import com.kaic.expensetracker.profile.ProfileDataSource;
import com.kaic.expensetracker.profile.ProfileFilter;
import com.kaic.expensetracker.profile.ProfileService;
import com.kaic.expensetracker.service.AccountService;
import com.kaic.expensetracker.service.BackupService;
import com.kaic.expensetracker.service.ExpenseService;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.server.ResponseStatusException;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest
class ProfilesTest {

    @Autowired private ProfileService profiles;
    @Autowired private ProfileFilter filter;
    @Autowired private ExpenseService expenseService;
    @Autowired private AccountService accountService;
    @Autowired private BackupService backupService;

    @BeforeEach
    @AfterEach
    void cleanUp() {
        for (ProfileService.Profile p : profiles.list()) {
            if (!ProfileContext.MAIN.equals(p.id())) {
                profiles.remove(p.id());
            }
        }
        for (ProfileService.TrashedProfile t : profiles.trashed()) {
            profiles.purge(t.id());
        }
        profiles.select(ProfileContext.MAIN);
        profiles.setLanguage("pt");
        expenseService.deleteAll();
    }

    private void spend(String name) {
        Expense e = new Expense();
        e.setName(name);
        e.setAmount(new BigDecimal("10.00"));
        e.setDate(LocalDate.of(2026, 5, 1));
        e.setAccount(accountService.defaultAccount());
        expenseService.save(e);
    }

    private List<String> names() {
        return expenseService.findAll().stream().map(Expense::getName).toList();
    }

    @Test
    void eachProfileHasItsOwnData() {
        spend("do principal");
        ProfileService.Profile other = profiles.create("Maria");

        ProfileContext.runAs(other.id(), () -> {
            assertTrue(names().isEmpty(), "um perfil novo começa vazio");
            spend("da Maria");
            assertEquals(List.of("da Maria"), names());
        });
        assertEquals(List.of("do principal"), names());
    }

    @Test
    void theCookieChoosesTheProfileAndTheLastOneIsTheFallback() throws Exception {
        ProfileService.Profile other = profiles.create("João");

        assertEquals(other.id(), profileSeenBy(other.id()));
        assertEquals(ProfileContext.MAIN, profileSeenBy(ProfileContext.MAIN));
        profiles.select(other.id());
        assertEquals(other.id(), profileSeenBy(null), "sem cookie vale o último escolhido");
        assertEquals(other.id(), profileSeenBy("naoexiste"), "cookie desconhecido é ignorado");
        profiles.select(ProfileContext.MAIN);
        assertEquals(ProfileContext.MAIN, profileSeenBy(null));
        assertEquals(ProfileContext.MAIN, ProfileContext.current(), "a thread volta ao normal depois da requisição");
    }

    private String profileSeenBy(String cookie) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("GET", "/expenses");
        if (cookie != null) {
            request.setCookies(new Cookie(ProfileFilter.COOKIE, cookie));
        }
        List<String> seen = new ArrayList<>();
        filter.doFilter(request, new MockHttpServletResponse(), new MockFilterChain() {
            @Override
            public void doFilter(jakarta.servlet.ServletRequest req, jakarta.servlet.ServletResponse res) {
                seen.add(ProfileContext.current());
            }
        });
        return seen.get(0);
    }

    @Test
    void namesAreCleanedAndMustBeUnique() {
        assertEquals("Ana Paula", profiles.create("  Ana   Paula ").name());
        assertEquals(409, status(() -> profiles.create("ana paula")));
        assertEquals(409, status(() -> profiles.create("principal")), "o nome do perfil principal também conta");
        assertEquals(400, status(() -> profiles.create("   ")));
        assertEquals(400, status(() -> profiles.create("x".repeat(ProfileService.MAX_NAME + 1))));
        String id = profiles.list().get(1).id();
        assertEquals("Ana", profiles.rename(id, "Ana").name());
        assertEquals("Ana", profiles.list().get(1).name());
    }

    private static int status(Runnable action) {
        try {
            action.run();
            return 200;
        } catch (ResponseStatusException e) {
            return e.getStatusCode().value();
        }
    }

    @Test
    void removingAProfileMovesItToTheTrashAndDeletingForGoodKeepsTheFolderAside() {
        ProfileService.Profile other = profiles.create("Temporário");
        java.nio.file.Path folder = profiles.folderOf(other.id());
        assertTrue(java.nio.file.Files.isDirectory(folder));

        profiles.remove(other.id());

        assertFalse(profiles.exists(other.id()), "nobody can switch to a trashed profile");
        assertTrue(profiles.existsAny(other.id()));
        assertTrue(java.nio.file.Files.isDirectory(folder), "the trash deletes nothing");
        assertEquals(List.of("Temporário"), profiles.trashed().stream().map(ProfileService.TrashedProfile::name).toList());
        assertEquals(1, profiles.list().size());
        assertEquals(400, status(() -> profiles.remove(ProfileContext.MAIN)));
        assertEquals(404, status(() -> profiles.remove("naoexiste")));
        assertEquals(404, status(() -> profiles.remove(other.id())), "already in the trash");

        assertEquals(400, status(() -> profiles.purge(ProfileContext.MAIN)));
        profiles.purge(other.id());
        assertFalse(profiles.existsAny(other.id()));
        assertFalse(java.nio.file.Files.isDirectory(folder), "the original folder moved away");
        assertTrue(java.nio.file.Files.isDirectory(folder.resolveSibling(".")), "but it stays inside profiles/");
    }

    @Test
    void aTrashedProfileCanBeRestoredAndTheNameIsKeptFreeOfClashes() {
        ProfileService.Profile first = profiles.create("Casa");
        profiles.remove(first.id());
        ProfileService.Profile second = profiles.create("Casa"); // the name is free while the other is in the trash
        assertEquals(409, status(() -> profiles.create("casa")));

        ProfileService.Profile back = profiles.restore(first.id());

        assertEquals("Casa (2)", back.name());
        assertTrue(profiles.exists(first.id()));
        assertTrue(profiles.trashed().isEmpty());
        assertEquals(404, status(() -> profiles.restore(first.id())), "no longer in the trash");
        assertNotEquals(first.id(), second.id());
    }

    @Test
    void theTrashDoesNotCountAgainstTheLimit() {
        for (int i = 0; i < ProfileService.MAX_PROFILES - 1; i++) {
            ProfileService.Profile p = profiles.create("P" + i);
            profiles.remove(p.id());
        }
        assertEquals(ProfileService.MAX_PROFILES - 1, profiles.trashed().size());
        assertEquals("Novo", profiles.create("Novo").name());
    }

    @Test
    void whatTheOldSyncLeftBehindIsErasedAndTheProfilesStay(@org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        java.nio.file.Files.writeString(dir.resolve("sync.json"), "{\"password\":\"x\"}");
        java.nio.file.Files.writeString(dir.resolve("profiles.properties"),
                "ids=abc\nname.abc=Casa\nlanguage=en\nsync.abc=1\nupdated.abc=2\nsent.main=3\npurged=z@1\n");
        ProfileDataSource source = org.mockito.Mockito.mock(ProfileDataSource.class);
        org.mockito.Mockito.when(source.folderOf(ProfileContext.MAIN)).thenReturn(dir);

        ProfileService old = new ProfileService(source);

        assertFalse(java.nio.file.Files.exists(dir.resolve("sync.json")), "it had passwords");
        assertEquals(List.of("Principal", "Casa"), old.list().stream().map(ProfileService.Profile::name).toList());
        assertEquals("en", old.language());
        String text = java.nio.file.Files.readString(dir.resolve("profiles.properties"));
        for (String gone : List.of("sync.", "updated.", "sent.", "purged")) assertFalse(text.contains(gone), gone);
    }

    @Test
    void backupsBelongToTheProfile() {
        ProfileService.Profile other = profiles.create("Com backup");
        spend("principal");
        BackupService.BackupInfo mainBackup = backupService.create();

        ProfileContext.runAs(other.id(), () -> {
            assertTrue(backupService.list().isEmpty(), "o perfil novo não vê os backups do principal");
            spend("antes");
            BackupService.BackupInfo own = backupService.create();
            spend("depois");
            backupService.restoreSaved(own.name());
            assertEquals(List.of("antes"), names());
        });

        assertEquals(List.of("principal"), names(), "restaurar o outro perfil não mexe no principal");
        assertTrue(backupService.list().stream().anyMatch(b -> b.name().equals(mainBackup.name())));
        backupService.delete(mainBackup.name());
    }

    @Test
    void limitsTheNumberOfProfilesAndTheLanguage() {
        for (int i = 1; i < ProfileService.MAX_PROFILES; i++) {
            profiles.create("Perfil " + i);
        }
        assertEquals(400, status(() -> profiles.create("Um a mais")));

        assertEquals("pt", profiles.language());
        profiles.setLanguage("en");
        assertEquals("en", profiles.language());
        assertEquals(400, status(() -> profiles.setLanguage("fr")));
    }
}
