package com.kaic.expensetracker.model;

import jakarta.persistence.Column;
import jakarta.persistence.EntityListeners;
import jakarta.persistence.MappedSuperclass;
import jakarta.persistence.PrePersist;
import lombok.Getter;
import lombok.Setter;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;
import java.util.UUID;

/**
 * What every main row has: a {@code uuid} (it stays the same in a backup restored elsewhere, unlike the numeric id) and
 * the time of its last change.
 */
@MappedSuperclass
@EntityListeners(TrackedEntity.Listener.class)
@Getter
@Setter
public abstract class TrackedEntity {

    @Column(name = "uuid", nullable = false, updatable = false, length = 36)
    private String uuid;

    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;

    public static class Listener {

        @PrePersist
        void ensureUuid(TrackedEntity entity) {
            if (entity.uuid == null) entity.uuid = UUID.randomUUID().toString();
        }
    }
}
