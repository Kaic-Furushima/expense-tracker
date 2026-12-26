package com.kaic.expensetracker.model;

import jakarta.persistence.*;
import lombok.Getter;
import lombok.Setter;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.math.BigDecimal;
import java.time.LocalDate;

/**
 * A product on the wish list. While it is wished for it belongs to no account; buying it records the real price and
 * the account and creates the matching expense.
 */
@Entity
@Table(name = "wish_items")
@Getter
@Setter
public class WishItem extends TrackedEntity {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    @Column(nullable = false, length = 120)
    private String name;

    @Column(name = "estimated_price", precision = 15, scale = 2)
    private BigDecimal estimatedPrice;

    /** ISO code of the item's currency; null means the main one. */
    @Column(length = 3)
    private String currency;

    private String notes;

    /** Expense category (optional); it comes already chosen when the item is bought. */
    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "category_id")
    private Category category;

    @Column(length = 500)
    private String url;

    @Enumerated(EnumType.STRING)
    @JdbcTypeCode(SqlTypes.VARCHAR)
    @Column(nullable = false, length = 10)
    private WishStatus status = WishStatus.WISHED;

    /** Pot that is meant to pay for it (optional). */
    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "pot_id")
    private Pot pot;

    @Column(name = "real_price", precision = 15, scale = 2)
    private BigDecimal realPrice;

    @Column(name = "purchase_date")
    private LocalDate purchaseDate;

    @ManyToOne(fetch = FetchType.EAGER)
    @JoinColumn(name = "expense_id")
    private Expense expense;

    /** The purchase that was undone when its transaction went to the trash; restoring the transaction brings it back. */
    @Column(name = "undo_expense_id")
    private Long undoExpenseId;

    @Column(name = "undo_real_price", precision = 15, scale = 2)
    private BigDecimal undoRealPrice;

    @Column(name = "undo_purchase_date")
    private LocalDate undoPurchaseDate;

    @Column(name = "undo_pot_id")
    private Long undoPotId;

    @Column(name = "undo_pot_amount", precision = 15, scale = 2)
    private BigDecimal undoPotAmount;

    @Column(name = "created_at", nullable = false)
    private LocalDate createdAt = LocalDate.now();
}
