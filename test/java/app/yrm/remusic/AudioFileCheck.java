package app.yrm.remusic;

import java.io.FileOutputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.file.Files;
import java.nio.file.Paths;

/**
 * Проверка AudioFile.java на компьютере (test/downloads-check.js):
 *   java app.yrm.remusic.AudioFileCheck <скачанный файл> <итоговый файл> <expect> <id3.bin> <flac.bin> <mp4.bin>
 * Собирает итоговый файл так же, как Downloads.java на телефоне, и печатает формат.
 */
public final class AudioFileCheck {
    private static String spans(long[] s) {
        StringBuilder b = new StringBuilder("[");
        for (int i = 0; i < s.length; i++) b.append(i > 0 ? "," : "").append(s[i]);
        return b.append("]").toString();
    }

    public static void main(String[] args) throws Exception {
        byte[] id3 = Files.readAllBytes(Paths.get(args[3]));
        byte[] flac = Files.readAllBytes(Paths.get(args[4]));
        byte[] mp4 = args.length > 5 ? Files.readAllBytes(Paths.get(args[5])) : new byte[0];
        try (RandomAccessFile f = new RandomAccessFile(args[0], "r"); OutputStream os = new FileOutputStream(args[1])) {
            long size = f.length();
            AudioFile.Layout lay = AudioFile.layout(f, size, args[2], id3, flac, mp4);
            for (byte[] p : lay.prefix) os.write(p);
            byte[] buf = new byte[1 << 16];
            long[] spans = lay.spans(size);
            for (int i = 0; i + 1 < spans.length; i += 2) {
                f.seek(spans[i]);
                long left = spans[i + 1] - spans[i];
                while (left > 0) {
                    int k = f.read(buf, 0, (int) Math.min(buf.length, left));
                    if (k < 0) break;
                    os.write(buf, 0, k);
                    left -= k;
                }
            }
            System.out.println("{\"format\":\"" + lay.format + "\",\"from\":" + lay.from + ",\"size\":" + lay.size(size)
                    + ",\"spans\":" + spans(lay.spans(size)) + ",\"note\":" + (lay.note == null ? "null" : "\"" + lay.note + "\"") + "}");
        }
    }
}
