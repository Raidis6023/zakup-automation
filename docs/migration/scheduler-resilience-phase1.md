# Scheduler reliability: first safe package

The existing 13 UI stages and manual endpoints remain compatible. This package isolates scheduled WB finance, orders and storage within the existing core lane, schedules only the selected component, persists each component's terminal status, respects component-specific retry times, and preserves failures while siblings progress. Ozon Seller planning no longer depends on Performance planning for v8. The advertising worker seeds its own historical tasks. Logs carry normalized component/step metadata, not raw provider bodies.

A returned exception can produce a terminal failure receipt; a killed handler without terminal evidence still remains quarantined. No automatic release on elapsed time: legacy writers are not fenced. No schema changes and no production data deletion are included. A separate verified migration is necessary for a durable per-date PostgreSQL queue, transactional WB storage publication, lease fencing and historical backlog reconciliation. Those are NOT claimed completed by this package.

Run `node scripts/docker-scheduler.test.mjs`, the full production build, and the disposable Docker checks before merging. Validate actual marketplace data and check the on-premises database before rollout. Rollback uses the prior release without resetting the scheduler volume.
