package com.kaic.expensetracker.repository;

import com.kaic.expensetracker.model.Pot;
import com.kaic.expensetracker.model.Category;
import com.kaic.expensetracker.model.WishItem;
import com.kaic.expensetracker.model.WishStatus;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

import java.util.List;
import java.util.Optional;

public interface WishItemRepository extends JpaRepository<WishItem, Long> {

    List<WishItem> findAllByOrderByIdDesc();

    Optional<WishItem> findByExpenseId(Long expenseId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update WishItem w set w.pot = null, w.updatedAt = current_timestamp where w.pot = :pot")
    void detachPot(Pot pot);

    Optional<WishItem> findFirstByUndoExpenseIdAndStatus(Long undoExpenseId, WishStatus status);

    /** Notes down the purchases about to be undone (of one transaction, or all of them when null), so they can come back. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = "update wish_items w set undo_expense_id = w.expense_id, undo_real_price = w.real_price, undo_purchase_date = w.purchase_date, "
            + "undo_pot_id = (select max(e.pot_id) from pot_entries e where e.wish_item_id = w.id and e.kind = 'PURCHASE'), "
            + "undo_pot_amount = (select -sum(e.amount) from pot_entries e where e.wish_item_id = w.id and e.kind = 'PURCHASE') "
            + "where w.expense_id = coalesce(cast(:expenseId as bigint), w.expense_id)", nativeQuery = true)
    void rememberPurchases(Long expenseId);

    /** Deleting the purchase transaction puts the item back on the wish list. */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update WishItem w set w.status = :status, w.expense = null, w.realPrice = null, w.purchaseDate = null, w.updatedAt = current_timestamp "
            + "where w.expense.id = :expenseId")
    void revertPurchase(Long expenseId, WishStatus status);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update WishItem w set w.status = :status, w.expense = null, w.realPrice = null, w.purchaseDate = null, w.updatedAt = current_timestamp "
            + "where w.expense is not null")
    void revertAllPurchases(WishStatus status);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("update WishItem w set w.category = null, w.updatedAt = current_timestamp where w.category = :category")
    void detachCategory(Category category);
}
