package com.kaic.expensetracker;

import com.kaic.expensetracker.model.PotMode;
import com.kaic.expensetracker.model.TransactionType;
import com.kaic.expensetracker.service.ExpenseService;
import com.kaic.expensetracker.service.PotService;
import com.kaic.expensetracker.service.RecurringService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.RepeatedTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.time.YearMonth;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** The screen asks for several lists at once: creating and paying what is due must happen only once. */
@SpringBootTest
class ConcurrentScheduleTest {

    @Autowired private RecurringService recurring;
    @Autowired private PotService pots;
    @Autowired private ExpenseService expenses;
    @Autowired private JdbcTemplate jdbc;

    @BeforeEach
    @AfterEach
    void clean() {
        expenses.deleteAll();
        recurring.findAll().forEach(p -> recurring.delete(p.getId()));
        pots.findAll().stream().filter(p -> p.getName().startsWith("Paralela")).forEach(p -> pots.delete(p.getId()));
    }

    private void atOnce(int threads, Runnable work) throws Exception {
        CyclicBarrier start = new CyclicBarrier(threads);
        try (ExecutorService pool = Executors.newFixedThreadPool(threads)) {
            List<Future<?>> all = new ArrayList<>();
            for (int i = 0; i < threads; i++) {
                all.add(pool.submit(() -> {
                    start.await();
                    work.run();
                    return null;
                }));
            }
            for (Future<?> f : all) f.get();
        }
    }

    @RepeatedTest(5)
    void parallelRequestsPayAndContributeOnlyOnce() throws Exception {
        String month = YearMonth.now().toString();
        for (int i = 0; i < 5; i++) {
            recurring.create(new RecurringService.Draft("Conta " + i, TransactionType.EXPENSE, new BigDecimal("10"), false, 1,
                    null, null, null, true, month, null, true));
        }
        pots.create(new PotService.Draft("Paralela", null, null, null, PotMode.FIXED, new BigDecimal("5"), month, true));
        // back to how the first opening of a new month finds them: nothing created yet
        jdbc.update("delete from recurring_occurrences");
        jdbc.update("delete from pot_entries");
        jdbc.update("delete from expenses");

        atOnce(6, () -> {
            recurring.occurrencesOf(YearMonth.now());
            pots.findAll();
        });
        assertEquals(5, expenses.findAll().size());
        assertEquals(1, jdbc.queryForObject("select count(*) from pot_entries", Integer.class));
    }
}
