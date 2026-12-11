package vn.devone.htmart.tc22poc;

public final class ReceiptBarcodeInputCheck {
    public static void main(String[] args) {
        var input = new ReceiptBarcodeInput();
        input.armContinuous();
        var first = input.batch();
        check(first.add("A") && first.add("B") && !first.add("A"),
                "A, B, A phải tạo đúng hai lượt");
        input.scannerWaiting();
        input.armContinuous();
        check(input.batch() == first && !first.add("B"), "Trạng thái scanner không xóa lô liên tục");
        first.remove("B");
        check(first.add("B"), "Mã lưu lỗi có thể quét lại");

        input.stop();
        input.scannerScanning();
        check(input.batch() == null, "Bỏ trạng thái quét còn đến sau khi dừng");
        input.scannerWaiting();
        check(input.batch() == null, "Bỏ mã đến muộn sau khi dừng");
        input.scannerScanning();
        check(input.batch().add("A") && !input.batch().add("A"), "Một lần bóp cò nhận mã một lần");
        input.scannerWaiting();
        check(input.batch() == null, "Đợi lần bóp cò tiếp theo");
        input.scannerScanning();
        check(input.batch().add("A"), "Lần bóp cò mới có thể đọc một món cùng SKU");

        input.armContinuous();
        check(input.batch().add("A"), "Lần bật liên tục mới có lô riêng");
        System.out.println("Quét liên tục, chống trùng, quét lại sau lỗi và dừng đều đạt.");
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
    }
}
