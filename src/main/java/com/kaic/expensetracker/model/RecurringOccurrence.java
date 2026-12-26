package com.kaic.expensetracker.model;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.math.BigDecimal;
import java.time.LocalDate;

/** One month of a {@link RecurringPayment}: pending until it is paid (manually or automatically) or skipped. */
@Entity
@Table(name = "recurring_occurrences")
@Getter
@Setter
public class RecurringOccurrence extends TrackedEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @ManyToOne(optional = false, fetch = FetchType.EAGER)
    @JoinColumn(name = "recurring_id", nullable = false)
    private RecurringPayment recurring;

    @Column(name = "occurrence_month", nullable = false, length = 7)
    private String month;

    @Column(name = "due_date", nullable = false)
    private LocalDate dueDate;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.VARCHAR)
    @Column(nullable = false, length = 10)
    private OccurrenceStatus status = OccurrenceStatus.PENDING;

    @Column(name = "paid_date")
    private LocalDate paidDate;

    @Column(precision = 15, scale = 2)
    private BigDecimal amount;

    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "expense_id")
    private Expense expense;

    /** What only this occurrence uses, when just this month was changed; null follows the rule. */
    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "own_account_id")
    private Account ownAccount;

    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "own_payment_method_id")
    private PaymentMethod ownPaymentMethod;

    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "own_category_id")
    private Category ownCategory;

    public Account account() {
        return ownAccount == null ? recurring.getAccount() : ownAccount;
    }

    public PaymentMethod paymentMethod() {
        return ownPaymentMethod == null ? recurring.getPaymentMethod() : ownPaymentMethod;
    }

    public Category category() {
        return ownCategory == null ? recurring.getCategory() : ownCategory;
    }
}
