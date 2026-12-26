package com.kaic.expensetracker.repository;

import com.kaic.expensetracker.model.Account;
import com.kaic.expensetracker.model.Category;
import com.kaic.expensetracker.model.OccurrenceStatus;
import com.kaic.expensetracker.model.PaymentMethod;
import com.kaic.expensetracker.model.RecurringOccurrence;
import com.kaic.expensetracker.model.RecurringPayment;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

public interface RecurringOccurrenceRepository extends JpaRepository<RecurringOccurrence, Long> {

    List<RecurringOccurrence> findByMonthOrderByDueDateAscIdAsc(String month);

    List<RecurringOccurrence> findByRecurring(RecurringPayment recurring);

    boolean existsByRecurringAndMonth(RecurringPayment recurring, String month);

    java.util.Optional<RecurringOccurrence> findFirstByRecurringAndMonth(RecurringPayment recurring, String month);

    long countByRecurringAndExpenseIsNotNull(RecurringPayment recurring);

    List<RecurringOccurrence> findByStatusAndDueDateLessThanEqual(OccurrenceStatus status, LocalDate date);

    long countByOwnAccount(Account account);

    @Modifying
    @Query("update RecurringOccurrence o set o.ownCategory = null, o.updatedAt = current_timestamp where o.ownCategory = :category")
    void detachCategory(Category category);

    @Modifying
    @Query("update RecurringOccurrence o set o.ownPaymentMethod = null, o.updatedAt = current_timestamp where o.ownPaymentMethod = :method")
    void detachPaymentMethod(PaymentMethod method);

    void deleteByRecurring(RecurringPayment recurring);

    /** A transaction that was deleted no longer backs its occurrence: skip it so auto-pay does not recreate it. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update RecurringOccurrence o set o.expense = null, o.status = :status, o.paidDate = null, o.updatedAt = :at "
            + "where o.expense.id = :expenseId")
    void detachExpense(Long expenseId, OccurrenceStatus status, LocalDateTime at);

    /** The occurrences released at that very moment (see TrashService: restoring the transaction pays them again). */
    List<RecurringOccurrence> findByStatusAndExpenseIsNullAndUpdatedAt(OccurrenceStatus status, LocalDateTime updatedAt);

    /** The occurrence shows the date and the amount of the transaction that paid it, also after an edit. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update RecurringOccurrence o set o.paidDate = :date, o.amount = :amount, o.updatedAt = current_timestamp "
            + "where o.expense.id = :expenseId and o.status = com.kaic.expensetracker.model.OccurrenceStatus.PAID")
    void syncWithExpense(Long expenseId, LocalDate date, BigDecimal amount);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update RecurringOccurrence o set o.expense = null, o.status = :status, o.paidDate = null, o.updatedAt = :at "
            + "where o.expense is not null")
    void detachAllExpenses(OccurrenceStatus status, LocalDateTime at);
}
