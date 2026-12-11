using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static class Program
{
    private static readonly Guid UsbPrint = new Guid("28d78fad-5a12-11d1-ae5b-0000f803a8c2");
    private const uint Get1284Id = 0x00220034;

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 2 && args[0] == "--launch")
            {
                StartConnector(Path.GetFullPath(args[1]));
                return 0;
            }
            if (args.Length != 2 || !Regex.IsMatch(args[0], @"\A[A-Z0-9]{1,64}\z") ||
                !Regex.IsMatch(args[1], @"\A(?:status|[0-9]|10)\z"))
                throw new ArgumentException("Invalid serial or reply type.");
            byte[] payload = Convert.FromBase64String(Console.ReadLine() ?? "");
            if (payload.Length == 0 || payload.Length > 8192)
                throw new ArgumentException("Invalid Zebra payload length.");

            using (SafeFileHandle printer = FindPrinter(args[0]))
            {
                if (!WriteFile(printer, payload, payload.Length, out int written, IntPtr.Zero))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Zebra USB write failed.");
                if (written != payload.Length) throw new IOException("Incomplete Zebra USB write.");
                if (args[1] != "0") Console.WriteLine(Convert.ToBase64String(ReadReply(printer, args[1])));
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }

    private static void StartConnector(string dir)
    {
        string entry = Path.Combine(dir, "app", "connector-zebra", "connector.mjs");
        string config = Path.Combine(dir, "connector.json");
        using (Process? connector = Process.Start(new ProcessStartInfo
        {
            FileName = Path.Combine(dir, "node.exe"),
            Arguments = "\"" + entry + "\" run \"" + config + "\"",
            UseShellExecute = false,
            CreateNoWindow = true,
            WorkingDirectory = dir,
        }))
        {
            if (connector == null) throw new IOException("Cannot start the HTMart connector.");
        }
    }

    private static byte[] ReadReply(SafeFileHandle printer, string expected)
    {
        var block = new byte[4096];
        using (var reply = new MemoryStream())
        {
            while (reply.Length < 16384)
            {
                if (!ReadFile(printer, block, block.Length, out int count, IntPtr.Zero))
                    throw new Win32Exception(Marshal.GetLastWin32Error(), "Zebra USB reply failed.");
                if (count == 0) break;
                reply.Write(block, 0, count);
                string data = Encoding.ASCII.GetString(reply.GetBuffer(), 0, (int)reply.Length);
                if (expected == "status"
                    ? data.Contains("ERRORS:") && data.Contains("WARNINGS:") && data.Split('\x03').Length >= 5
                    : Regex.Matches(data, "\"[^\"]*\"").Count >= int.Parse(expected))
                    return reply.ToArray();
            }
        }
        throw new IOException("Incomplete Zebra USB reply.");
    }

    private static SafeFileHandle FindPrinter(string serial)
    {
        Guid usbPrint = UsbPrint;
        IntPtr devices = SetupDiGetClassDevsW(ref usbPrint, IntPtr.Zero, IntPtr.Zero, 0x12);
        if (devices == new IntPtr(-1)) throw new Win32Exception(Marshal.GetLastWin32Error());
        SafeFileHandle? selected = null;
        try
        {
            for (uint index = 0; ; index++)
            {
                var data = new InterfaceData { Size = Marshal.SizeOf<InterfaceData>() };
                if (!SetupDiEnumDeviceInterfaces(devices, IntPtr.Zero, ref usbPrint, index, ref data))
                {
                    int error = Marshal.GetLastWin32Error();
                    if (error == 259) break; // ERROR_NO_MORE_ITEMS
                    throw new Win32Exception(error);
                }
                string path = DevicePath(devices, ref data);
                if (path.IndexOf("#VID_0A5F&", StringComparison.OrdinalIgnoreCase) < 0) continue;
                var handle = CreateFileW(path, 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
                if (handle.IsInvalid || !Matches(handle, serial))
                {
                    handle.Dispose();
                    continue;
                }
                if (selected != null)
                {
                    handle.Dispose();
                    throw new IOException("Multiple Zebra USB interfaces matched the serial.");
                }
                selected = handle;
            }
            if (selected == null)
                throw new IOException("Cannot open the matching ZT411R 203-dpi USBPRINT device. Check the serial, USB printing driver and exclusive use.");
            var result = selected;
            selected = null;
            return result;
        }
        finally
        {
            selected?.Dispose();
            SetupDiDestroyDeviceInfoList(devices);
        }
    }

    private static bool Matches(SafeFileHandle device, string serial)
    {
        var buffer = new byte[4094];
        if (!DeviceIoControl(device, Get1284Id, IntPtr.Zero, 0, buffer, buffer.Length, out int length, IntPtr.Zero) ||
            length <= 2) return false;
        string id = Encoding.ASCII.GetString(buffer, 2, length - 2).TrimEnd('\0');
        var number = Regex.Match(id, @"(?:^|;)(?:SERN|SN):\s*([^;]+)", RegexOptions.IgnoreCase);
        return number.Success && number.Groups[1].Value.Trim() == serial &&
            Regex.IsMatch(id, @"(?:^|;)(?:MDL|MODEL):[^;]*\bZT411R-203dpi\b", RegexOptions.IgnoreCase);
    }

    private static string DevicePath(IntPtr devices, ref InterfaceData data)
    {
        SetupDiGetDeviceInterfaceDetailW(devices, ref data, IntPtr.Zero, 0, out int size, IntPtr.Zero);
        if (size < 6) throw new Win32Exception(Marshal.GetLastWin32Error());
        IntPtr detail = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.WriteInt32(detail, IntPtr.Size == 8 ? 8 : 6);
            if (!SetupDiGetDeviceInterfaceDetailW(devices, ref data, detail, size, out _, IntPtr.Zero))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            return Marshal.PtrToStringUni(IntPtr.Add(detail, sizeof(int))) ?? "";
        }
        finally { Marshal.FreeHGlobal(detail); }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct InterfaceData
    {
        public int Size;
        public Guid ClassGuid;
        public int Flags;
        public UIntPtr Reserved;
    }

    [DllImport("setupapi.dll", ExactSpelling = true, SetLastError = true)]
    private static extern IntPtr SetupDiGetClassDevsW(ref Guid guid, IntPtr enumerator, IntPtr owner, uint flags);
    [DllImport("setupapi.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool SetupDiEnumDeviceInterfaces(IntPtr devices, IntPtr device, ref Guid guid, uint index, ref InterfaceData data);
    [DllImport("setupapi.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool SetupDiGetDeviceInterfaceDetailW(IntPtr devices, ref InterfaceData data, IntPtr detail, int size, out int required, IntPtr info);
    [DllImport("setupapi.dll", ExactSpelling = true)]
    private static extern bool SetupDiDestroyDeviceInfoList(IntPtr devices);
    [DllImport("kernel32.dll", ExactSpelling = true, CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool DeviceIoControl(SafeFileHandle device, uint code, IntPtr input, int inputSize, [Out] byte[] output, int outputSize, out int written, IntPtr overlapped);
    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool ReadFile(SafeFileHandle device, [Out] byte[] buffer, int size, out int read, IntPtr overlapped);
    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern bool WriteFile(SafeFileHandle device, byte[] buffer, int size, out int written, IntPtr overlapped);
}
