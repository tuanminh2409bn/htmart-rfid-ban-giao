package vn.devone.htmart.tc22poc;

import java.util.function.BiConsumer;

/**
 * Integration boundary between the Inventory Count UI and the underlying
 * TC22R pairing / ScanActivity / Outbox operations.
 *
 * Production mode delegates directly to {@link ScanActivity#pairedReader()},
 * {@link ScanActivity#loadInventoryCount(String, BiConsumer)} and
 * {@link ScanActivity#scanInventoryEpcs(String, BiConsumer)}.
 * Debug preview mode swaps in {@link InventoryCountFixtureGateway}.
 */
interface InventoryCountGateway {
    record DeviceContext(boolean paired, String warehouseId, String warehouseName, String deviceId) {
        static DeviceContext unpaired() {
            return new DeviceContext(false, "", "", "");
        }

        String displayWarehouse() {
            if (warehouseName != null && !warehouseName.isEmpty()
                    && warehouseId != null && !warehouseId.isEmpty()
                    && !warehouseName.equals(warehouseId)) {
                return warehouseName + " (" + warehouseId + ")";
            }
            if (warehouseId != null && !warehouseId.isEmpty()) return warehouseId;
            return warehouseName != null ? warehouseName : "";
        }
    }

    DeviceContext currentDevice();

    boolean isWifiConnected();

    void loadInventoryCount(String countId, BiConsumer<Outbox.InventoryCount, Exception> completion);

    void scanInventoryEpcs(String countId, BiConsumer<Outbox.InventoryScan, Exception> completion);
}
