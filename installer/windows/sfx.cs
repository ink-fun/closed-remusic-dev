// Однофайловый установщик YRM: каркас компилируется csc.exe (есть в каждой Windows с .NET 4),
// к нему приклеивается setup.zip (offset в последних 8 байтах файла). Каркас распаковывает архив
// во временную папку и запускает install.cmd. Значок и версия — прямо здесь, rcedit не нужен.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;

[assembly: AssemblyTitle("ReMusic Setup")]
[assembly: AssemblyProduct("__PRODUCT__")]
[assembly: AssemblyFileVersion("__VERSION__")]
[assembly: AssemblyInformationalVersion("__VERSION__")]
[assembly: ComVisible(false)]

/** Только кусок файла с zip-архивом: ZipArchive ищет оглавление с конца потока,
 *  а у нас в конце файла — 8 байт с длиной payload-а. */
class OffsetStream : Stream
{
    readonly Stream baseStream;
    readonly long baseOffset, payloadLength;
    long position;

    public OffsetStream(Stream baseStream, long baseOffset, long payloadLength)
    {
        this.baseStream = baseStream;
        this.baseOffset = baseOffset;
        this.payloadLength = payloadLength;
    }
    public override bool CanRead { get { return true; } }
    public override bool CanSeek { get { return true; } }
    public override bool CanWrite { get { return false; } }
    public override long Length { get { return payloadLength; } }
    public override long Position
    {
        get { return position; }
        set { position = value; }
    }
    public override int Read(byte[] buffer, int offset, int count)
    {
        if (position >= payloadLength) return 0;
        baseStream.Seek(baseOffset + position, SeekOrigin.Begin);
        int read = baseStream.Read(buffer, offset, (int)Math.Min((long)count, payloadLength - position));
        position += read;
        return read;
    }
    public override long Seek(long offset, SeekOrigin origin)
    {
        position = origin == SeekOrigin.Begin ? offset : origin == SeekOrigin.Current ? position + offset : payloadLength + offset;
        return position;
    }
    public override void SetLength(long value) { throw new NotSupportedException(); }
    public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
    public override void Flush() { }
}

static class Sfx
{
    static int Main(string[] args)
    {
        string self = Assembly.GetExecutingAssembly().Location;
        if (string.IsNullOrEmpty(self))
        {
            Console.WriteLine("Setup error: cannot locate the executable.");
            return 1;
        }
        // Payload: [zip][8 байт little-endian длина zip].
        long payloadLength = 0;
        using (FileStream fs = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
        {
            if (fs.Length < 16) { Console.WriteLine("Setup error: payload is missing."); return 1; }
            fs.Seek(-8, SeekOrigin.End);
            byte[] tail = new byte[8];
            if (fs.Read(tail, 0, 8) != 8) { Console.WriteLine("Setup error: payload is missing."); return 1; }
            payloadLength = BitConverter.ToInt64(tail, 0);
            if (payloadLength <= 0 || payloadLength > fs.Length - 16) { Console.WriteLine("Setup error: payload is missing."); return 1; }
        }
        string tmp = Path.Combine(Path.GetTempPath(), "yrm-setup-" + Guid.NewGuid().ToString("N").Substring(0, 8));
        string cmd = null;
        try
        {
            Directory.CreateDirectory(tmp);
            using (FileStream fs = new FileStream(self, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (Stream limited = new OffsetStream(fs, fs.Length - 8 - payloadLength, payloadLength))
            using (ZipArchive zip = new ZipArchive(limited, ZipArchiveMode.Read, true))
            {
                foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        string target = Path.GetFullPath(Path.Combine(tmp, entry.FullName));
                        if (!target.StartsWith(Path.GetFullPath(tmp) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                        {
                            Console.WriteLine("Setup error: bad entry path.");
                            return 1;
                        }
                        if (string.IsNullOrEmpty(entry.Name)) Directory.CreateDirectory(target);
                        else
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(target));
                            entry.ExtractToFile(target, true);
                        }
                    }
            }
            // Архив содержит одну папку «ReMusic-setup» — install.cmd лежит в ней.
            string probe = Path.Combine(tmp, "install.cmd");
            if (File.Exists(probe)) cmd = probe;
            else
            {
                foreach (string d in Directory.GetDirectories(tmp))
                {
                    string c = Path.Combine(d, "install.cmd");
                    if (File.Exists(c)) { cmd = c; break; }
                }
            }
            if (cmd == null) { Console.WriteLine("Setup error: install.cmd not found in payload."); return 1; }
            string extra = "";
            for (int i = 0; i < args.Length; i++) extra += " \"" + args[i].Replace("\"", "\\\"") + "\"";
            ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/d /c \"\"" + cmd + "\"" + extra + "\"");
            psi.UseShellExecute = false;
            Process p = Process.Start(psi);
            p.WaitForExit();
            return p.ExitCode;
        }
        catch (Exception e)
        {
            Console.WriteLine("Setup error: " + e.Message);
            return 1;
        }
        finally
        {
            try { if (Directory.Exists(tmp)) Directory.Delete(tmp, true); } catch (Exception) { }
        }
    }
}
