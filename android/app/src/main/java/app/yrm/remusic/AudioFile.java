package app.yrm.remusic;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Скачанный файл: формат по первым байтам и наши теги вместо старых (как finalize в src/main/downloads.js).
 *  - MP3: наш тег ID3v2 + звук без старого тега;
 *  - FLAC: «fLaC», служебные блоки исходника (STREAMINFO, SEEKTABLE…) и наши VORBIS_COMMENT + PICTURE + PADDING;
 *  - фрагментированный MP4 (SoundCloud, YouTube): обычный M4A с iTunes-тегами (как mp4Layout в downloads-core.js);
 *  - остальные форматы — как есть.
 * Без зависимостей от Android — проверяется на компьютере (test/java/AudioFileCheck.java).
 */
final class AudioFile {
    private static final Set<String> KNOWN = new HashSet<>(Arrays.asList("mp3", "flac", "m4a", "aac", "webm", "ogg", "wav"));

    private AudioFile() {
    }

    /** Что записать в итоговый файл: prefix, затем куски исходника spans ([от, до) парами; null — всё с позиции from). */
    static final class Layout {
        final String format;
        final List<byte[]> prefix;
        final long from;
        final long[] spans;
        final String note;

        Layout(String format, List<byte[]> prefix, long from, String note) {
            this(format, prefix, from, null, note);
        }

        Layout(String format, List<byte[]> prefix, long from, long[] spans, String note) {
            this.format = format;
            this.prefix = Collections.unmodifiableList(prefix);
            this.from = from;
            this.spans = spans;
            this.note = note;
        }

        /** Куски исходника по порядку: [от0, до0, от1, до1, …]. */
        long[] spans(long total) {
            return spans != null ? spans : new long[] {from, total};
        }

        long size(long total) {
            long n = 0;
            long[] sp = spans(total);
            for (int i = 0; i + 1 < sp.length; i += 2) n += sp[i + 1] - sp[i];
            for (byte[] p : prefix) n += p.length;
            return n;
        }
    }

    /** Длина тега ID3v2 в начале файла (0 — тега нет). */
    static long id3Size(byte[] b) {
        if (b.length < 10 || b[0] != 'I' || b[1] != 'D' || b[2] != '3') return 0;
        long size = ((b[6] & 0x7f) << 21) | ((b[7] & 0x7f) << 14) | ((b[8] & 0x7f) << 7) | (b[9] & 0x7f);
        return 10 + size + ((b[5] & 0x10) != 0 ? 10 : 0);
    }

    private static String ascii(byte[] b, int from, int len) {
        return b.length < from + len ? "" : new String(b, from, len, StandardCharsets.ISO_8859_1);
    }

    /** Формат звука по первым байтам (как sniffAudio в downloads-core.js). */
    static String sniff(byte[] b) {
        if (b.length < 4) return "";
        String s4 = ascii(b, 0, 4);
        int b0 = b[0] & 0xff;
        int b1 = b[1] & 0xff;
        if (s4.equals("fLaC")) return "flac";
        if (s4.equals("OggS")) return "ogg";
        if (b0 == 0x1a && b1 == 0x45 && (b[2] & 0xff) == 0xdf && (b[3] & 0xff) == 0xa3) return "webm";
        if (s4.equals("RIFF") && ascii(b, 8, 4).equals("WAVE")) return "wav";
        String box = ascii(b, 4, 4);
        if (box.equals("ftyp") || box.equals("styp") || box.equals("moov") || box.equals("moof") || box.equals("sidx")) return "m4a";
        if (b0 == 0xff && (b1 & 0xf6) == 0xf0) return "aac";
        if (b0 == 0xff && (b1 & 0xe0) == 0xe0 && (b1 & 0x06) != 0) return "mp3";
        return "";
    }

    static byte[] read(RandomAccessFile f, long pos, int len) throws IOException {
        byte[] b = new byte[Math.max(0, len)];
        f.seek(pos);
        int n = 0;
        while (n < b.length) {
            int k = f.read(b, n, b.length - n);
            if (k < 0) break;
            n += k;
        }
        return n == b.length ? b : Arrays.copyOf(b, n);
    }

    /** Блоки метаданных FLAC без старых тегов, обложек и заполнителя (флаг «последний» снят); null — файл повреждён. */
    private static List<byte[]> flacKept(RandomAccessFile f, long start, long size, long[] audioStart) throws IOException {
        long pos = start + 4;
        List<byte[]> kept = new ArrayList<>();
        for (int guard = 0; guard < 512; guard++) {
            byte[] hb = read(f, pos, 4);
            if (hb.length < 4) return null;
            boolean last = (hb[0] & 0x80) != 0;
            int type = hb[0] & 0x7f;
            int len = ((hb[1] & 0xff) << 16) | ((hb[2] & 0xff) << 8) | (hb[3] & 0xff);
            if (pos + 4 + len > size) return null;
            if (type != 1 && type != 4 && type != 6) {
                byte[] block = new byte[4 + len];
                block[0] = (byte) type;
                block[1] = hb[1];
                block[2] = hb[2];
                block[3] = hb[3];
                f.seek(pos + 4);
                f.readFully(block, 4, len);
                kept.add(block);
            }
            pos += 4 + len;
            if (last) {
                audioStart[0] = pos;
                return kept;
            }
        }
        return null;
    }

    /**
     * Раскладка итогового файла. expect — формат, который ждали (по MIME-типу или ссылке),
     * id3, flacTags и mp4Tags — готовые теги из downloads-core.js (могут быть пустыми).
     */
    static Layout layout(RandomAccessFile f, long size, String expect, byte[] id3, byte[] flacTags, byte[] mp4Tags) throws IOException {
        long skip = id3Size(read(f, 0, (int) Math.min(size, 64)));
        if (skip >= size) skip = 0;
        String fmt = sniff(read(f, skip, 16));
        if (fmt.isEmpty()) fmt = skip > 0 ? "mp3" : expect == null ? "" : expect;
        if (!KNOWN.contains(fmt)) fmt = "mp3";
        List<byte[]> prefix = new ArrayList<>();
        if (fmt.equals("mp3")) {
            if (id3 != null && id3.length > 0) prefix.add(id3);
            return new Layout(fmt, prefix, skip, null);
        }
        if (fmt.equals("flac") && flacTags != null && flacTags.length > 0) {
            long[] audio = new long[1];
            List<byte[]> kept = flacKept(f, skip, size, audio);
            if (kept == null) return new Layout(fmt, prefix, 0, "повреждённый FLAC — теги не записаны");
            prefix.add("fLaC".getBytes(StandardCharsets.ISO_8859_1));
            prefix.addAll(kept);
            prefix.add(flacTags);
            return new Layout(fmt, prefix, audio[0], null);
        }
        if (fmt.equals("m4a") && mp4Tags != null && mp4Tags.length > 0) {
            Layout m;
            try {
                m = mp4(f, size, mp4Tags);
            } catch (RuntimeException e) {
                m = null;
            }
            if (m != null) return m;
        }
        return new Layout(fmt, prefix, 0, null);
    }

    // ---------- MP4 (M4A) ----------

    private static final long MP4_MAX_BOX = 16L * 1024 * 1024;

    private static long rd32(byte[] b, long o) {
        int i = (int) o;
        return ((b[i] & 0xffL) << 24) | ((b[i + 1] & 0xff) << 16) | ((b[i + 2] & 0xff) << 8) | (b[i + 3] & 0xff);
    }

    private static long rd64(byte[] b, long o) {
        return (rd32(b, o) << 32) | rd32(b, o + 4);
    }

    private static int rds32(byte[] b, long o) {
        return (int) rd32(b, o);
    }

    private static final class Box {
        final String type;
        final long start;
        final long end;
        final long body;

        Box(String type, long start, long end, long body) {
            this.type = type;
            this.start = start;
            this.end = end;
            this.body = body;
        }
    }

    private static List<Box> children(byte[] b, long from, long to) {
        if (to > b.length) return null;
        List<Box> out = new ArrayList<>();
        long p = from;
        while (p + 8 <= to) {
            long size = rd32(b, p);
            long hdr = 8;
            if (size == 1) {
                if (p + 16 > to) return null;
                size = rd64(b, p + 8);
                hdr = 16;
            } else if (size == 0) {
                size = to - p;
            }
            if (size < hdr || p + size > to) return null;
            out.add(new Box(ascii(b, (int) p + 4, 4), p, p + size, p + hdr));
            p += size;
        }
        return out;
    }

    private static Box pick(List<Box> list, String type) {
        if (list == null) return null;
        for (Box x : list) if (x.type.equals(type)) return x;
        return null;
    }

    private static List<Box> all(List<Box> list, String type) {
        List<Box> out = new ArrayList<>();
        if (list != null) for (Box x : list) if (x.type.equals(type)) out.add(x);
        return out;
    }

    private static byte[] be32(long v) {
        return new byte[] {(byte) (v >>> 24), (byte) (v >>> 16), (byte) (v >>> 8), (byte) v};
    }

    private static byte[] latin1(String s) {
        return s.getBytes(StandardCharsets.ISO_8859_1);
    }

    private static byte[] box(String type, byte[]... parts) {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        for (byte[] p : parts) if (p != null) body.write(p, 0, p.length);
        ByteArrayOutputStream out = new ByteArrayOutputStream(body.size() + 8);
        out.write(be32(body.size() + 8), 0, 4);
        out.write(latin1(type), 0, 4);
        byte[] b = body.toByteArray();
        out.write(b, 0, b.length);
        return out.toByteArray();
    }

    private static byte[] u32s(long[] values, int n) {
        byte[] out = new byte[n * 4];
        for (int i = 0; i < n; i++) {
            long v = values[i];
            out[i * 4] = (byte) (v >>> 24);
            out[i * 4 + 1] = (byte) (v >>> 16);
            out[i * 4 + 2] = (byte) (v >>> 8);
            out[i * 4 + 3] = (byte) v;
        }
        return out;
    }

    private static boolean boxType(String t) {
        if (t.length() != 4) return false;
        for (int i = 0; i < 4; i++) {
            char c = t.charAt(i);
            if (!((c >= 0x20 && c <= 0x7e) || c == 0xa9)) return false;
        }
        return true;
    }

    /** Простая растущая таблица чисел. */
    private static final class Longs {
        long[] a = new long[1024];
        int n;

        void add(long v) {
            if (n == a.length) a = Arrays.copyOf(a, n * 2);
            a[n++] = v;
        }
    }

    /**
     * Фрагментированный MP4 → обычный M4A: ftyp + moov (таблицы сэмплов и udta с тегами) + mdat.
     * Звук не перекодируется. null — файл не фрагментированный или необычный (сохраняется как есть).
     */
    static Layout mp4(RandomAccessFile f, long size, byte[] udta) throws IOException {
        List<Box> top = new ArrayList<>();
        for (long p = 0; p + 8 <= size; ) {
            byte[] h = read(f, p, 16);
            if (h.length < 8) return null;
            long len = rd32(h, 0);
            long hdr = 8;
            if (len == 1) {
                if (h.length < 16) return null;
                len = rd64(h, 8);
                hdr = 16;
            } else if (len == 0) {
                len = size - p;
            }
            String type = ascii(h, 4, 4);
            if (len < hdr || p + len > size || !boxType(type) || top.size() > 100000) return null;
            top.add(new Box(type, p, p + len, p + hdr));
            p += len;
        }
        List<Box> moovs = all(top, "moov");
        List<Box> moofs = all(top, "moof");
        if (moovs.size() != 1 || moofs.isEmpty() || moovs.get(0).end - moovs.get(0).start > MP4_MAX_BOX) return null;
        Box mv = moovs.get(0);
        byte[] moov = read(f, mv.start, (int) (mv.end - mv.start));
        if (moov.length != mv.end - mv.start) return null;
        List<Box> mk = children(moov, mv.body - mv.start, moov.length);
        Box mvhd = pick(mk, "mvhd");
        List<Box> traks = all(mk, "trak");
        if (mvhd == null || traks.size() != 1) return null;
        List<Box> tk = children(moov, traks.get(0).body, traks.get(0).end);
        Box tkhd = pick(tk, "tkhd");
        Box mdia = pick(tk, "mdia");
        if (tkhd == null || mdia == null) return null;
        List<Box> md = children(moov, mdia.body, mdia.end);
        Box mdhd = pick(md, "mdhd");
        Box hdlr = pick(md, "hdlr");
        Box minf = pick(md, "minf");
        if (mdhd == null || hdlr == null || minf == null || !ascii(moov, (int) hdlr.body + 8, 4).equals("soun")) return null;
        List<Box> mi = children(moov, minf.body, minf.end);
        Box stbl = pick(mi, "stbl");
        Box stsd = stbl == null ? null : pick(children(moov, stbl.body, stbl.end), "stsd");
        if (stsd == null) return null;
        long trackId = rd32(moov, tkhd.body + (moov[(int) tkhd.body] == 1 ? 20 : 12));
        long mdTs = rd32(moov, mdhd.body + (moov[(int) mdhd.body] == 1 ? 20 : 12));
        long mvTs = rd32(moov, mvhd.body + (moov[(int) mvhd.body] == 1 ? 20 : 12));
        if (mdTs == 0 || mvTs == 0) return null;
        long defDur = 0;
        long defSize = 0;
        Box mvex = pick(mk, "mvex");
        List<Box> mx = mvex == null ? null : children(moov, mvex.body, mvex.end);
        if (mx != null) {
            for (Box t : mx) {
                if (t.type.equals("trex") && t.end - t.body >= 24 && rd32(moov, t.body + 4) == trackId) {
                    defDur = rd32(moov, t.body + 12);
                    defSize = rd32(moov, t.body + 16);
                }
            }
        }
        List<Box> mdats = all(top, "mdat");

        Longs durations = new Longs();
        Longs sizes = new Longs();
        List<long[]> chunks = new ArrayList<>(); // {начало в исходнике, сэмплов, байт}
        for (Box mf : moofs) {
            if (mf.end - mf.start > MP4_MAX_BOX) return null;
            byte[] b = read(f, mf.start, (int) (mf.end - mf.start));
            if (b.length != mf.end - mf.start) return null;
            List<Box> trafs = all(children(b, mf.body - mf.start, b.length), "traf");
            if (trafs.size() != 1) return null;
            List<Box> tf = children(b, trafs.get(0).body, trafs.get(0).end);
            Box tfhd = pick(tf, "tfhd");
            if (tfhd == null || rd32(b, tfhd.body + 4) != trackId) return null;
            long flags = rd32(b, tfhd.body) & 0xffffff;
            long o = tfhd.body + 8;
            long base = mf.start;
            if ((flags & 0x1) != 0) {
                base = rd64(b, o);
                o += 8;
            }
            if ((flags & 0x2) != 0) {
                if (rd32(b, o) != 1) return null;
                o += 4;
            }
            long fDur = defDur;
            long fSize = defSize;
            if ((flags & 0x8) != 0) {
                fDur = rd32(b, o);
                o += 4;
            }
            if ((flags & 0x10) != 0) fSize = rd32(b, o);
            long next = base;
            for (Box tr : all(tf, "trun")) {
                long tflags = rd32(b, tr.body) & 0xffffff;
                long count = rd32(b, tr.body + 4);
                long q = tr.body + 8;
                long start = next;
                if ((tflags & 0x1) != 0) {
                    start = base + rds32(b, q);
                    q += 4;
                }
                if ((tflags & 0x4) != 0) q += 4;
                long per = ((tflags >> 8) & 1) * 4 + ((tflags >> 9) & 1) * 4 + ((tflags >> 10) & 1) * 4 + ((tflags >> 11) & 1) * 4;
                if (q + per * count > tr.end || durations.n + count > 2000000) return null;
                long bytes = 0;
                for (long i = 0; i < count; i++) {
                    long d = fDur;
                    long s = fSize;
                    if ((tflags & 0x100) != 0) {
                        d = rd32(b, q);
                        q += 4;
                    }
                    if ((tflags & 0x200) != 0) {
                        s = rd32(b, q);
                        q += 4;
                    }
                    if ((tflags & 0x400) != 0) q += 4;
                    if ((tflags & 0x800) != 0) {
                        if (rd32(b, q) != 0) return null;
                        q += 4;
                    }
                    durations.add(d);
                    sizes.add(s);
                    bytes += s;
                }
                if (count > 0) {
                    boolean inside = false;
                    for (Box x : mdats) {
                        if (start >= x.body && start + bytes <= x.end) {
                            inside = true;
                            break;
                        }
                    }
                    if (bytes == 0 || !inside) return null;
                    chunks.add(new long[] {start, count, bytes});
                }
                next = start + bytes;
            }
        }
        if (durations.n == 0) return null;
        long total = 0;
        for (int i = 0; i < durations.n; i++) total += durations.a[i];
        long movieDur = Math.round(((double) total * (double) mvTs) / (double) mdTs);
        if (total > 0xffffffffL || movieDur > 0xffffffffL) return null;

        Longs stts = new Longs();
        for (int i = 0; i < durations.n; i++) {
            long d = durations.a[i];
            if (stts.n > 0 && stts.a[stts.n - 1] == d) stts.a[stts.n - 2] += 1;
            else {
                stts.add(1);
                stts.add(d);
            }
        }
        Longs stsc = new Longs();
        for (int i = 0; i < chunks.size(); i++) {
            long c = chunks.get(i)[1];
            if (stsc.n == 0 || stsc.a[stsc.n - 2] != c) {
                stsc.add(i + 1);
                stsc.add(c);
                stsc.add(1);
            }
        }
        boolean same = true;
        for (int i = 1; i < sizes.n && same; i++) same = sizes.a[i] == sizes.a[0];
        byte[] sttsBox = box("stts", be32(0), be32(stts.n / 2), u32s(stts.a, stts.n));
        byte[] stscBox = box("stsc", be32(0), be32(stsc.n / 3), u32s(stsc.a, stsc.n));
        byte[] stszBox = same
                ? box("stsz", be32(0), be32(sizes.a[0]), be32(sizes.n))
                : box("stsz", be32(0), be32(0), be32(sizes.n), u32s(sizes.a, sizes.n));

        // Пропуск в начале (задержка кодера) из списка правок — сохраняем, остальное не нужно.
        byte[] edts = null;
        Box ed = pick(tk, "edts");
        Box elst = ed == null ? null : pick(children(moov, ed.body, ed.end), "elst");
        if (elst != null && elst.end - elst.body >= 20 && rd32(moov, elst.body + 4) == 1) {
            long skip = moov[(int) elst.body] == 1 ? (elst.end - elst.body >= 28 ? rd64(moov, elst.body + 16) : -1) : rds32(moov, elst.body + 12);
            if (skip > 0 && skip < total) {
                long seg = Math.round(((double) (total - skip) * (double) mvTs) / (double) mdTs);
                edts = box("edts", box("elst", be32(0), be32(1), be32(seg), be32(skip), be32(0x10000)));
            }
        }
        byte[] ftyp = box("ftyp", latin1("M4A "), be32(0), latin1("M4A "), latin1("mp42"), latin1("isom"));
        long dataLen = 0;
        for (long[] c : chunks) dataLen += c[2];
        long[] offsets = new long[chunks.size()];
        long at = ftyp.length + buildMoov(moov, mvhd, tkhd, md, mi, stsd, sttsBox, stscBox, stszBox, offsets, edts, udta, total, movieDur).length + 8;
        for (int i = 0; i < chunks.size(); i++) {
            offsets[i] = at;
            at += chunks.get(i)[2];
        }
        if (at > 0xffffffffL) return null;
        byte[] moovNew = buildMoov(moov, mvhd, tkhd, md, mi, stsd, sttsBox, stscBox, stszBox, offsets, edts, udta, total, movieDur);
        List<byte[]> prefix = new ArrayList<>();
        prefix.add(ftyp);
        prefix.add(moovNew);
        prefix.add(be32(dataLen + 8));
        prefix.add(latin1("mdat"));
        Longs spans = new Longs();
        for (long[] c : chunks) {
            if (spans.n > 0 && spans.a[spans.n - 1] == c[0]) spans.a[spans.n - 1] = c[0] + c[2];
            else {
                spans.add(c[0]);
                spans.add(c[0] + c[2]);
            }
        }
        return new Layout("m4a", prefix, 0, Arrays.copyOf(spans.a, spans.n), null);
    }

    private static byte[] copy(byte[] b, Box x) {
        return Arrays.copyOfRange(b, (int) x.start, (int) x.end);
    }

    private static byte[] withDur(byte[] b, Box x, int off0, int off1, long value) {
        byte[] c = copy(b, x);
        int rel = (int) (x.body - x.start);
        if (c[rel] == 1) {
            System.arraycopy(be32(value / 4294967296L), 0, c, rel + off1, 4);
            System.arraycopy(be32(value & 0xffffffffL), 0, c, rel + off1 + 4, 4);
        } else {
            System.arraycopy(be32(value), 0, c, rel + off0, 4);
        }
        return c;
    }

    private static byte[] buildMoov(byte[] moov, Box mvhd, Box tkhd, List<Box> md, List<Box> mi, Box stsd, byte[] stts, byte[] stsc,
            byte[] stsz, long[] offsets, byte[] edts, byte[] udta, long total, long movieDur) {
        byte[] stblNew = box("stbl", copy(moov, stsd), stts, stsc, stsz, box("stco", be32(0), be32(offsets.length), u32s(offsets, offsets.length)));
        List<byte[]> minfKids = new ArrayList<>();
        for (Box x : mi) minfKids.add(x.type.equals("stbl") ? stblNew : copy(moov, x));
        byte[] minfNew = box("minf", minfKids.toArray(new byte[0][]));
        List<byte[]> mdiaKids = new ArrayList<>();
        for (Box x : md) {
            if (x.type.equals("mdhd")) mdiaKids.add(withDur(moov, x, 16, 24, total));
            else if (x.type.equals("minf")) mdiaKids.add(minfNew);
            else mdiaKids.add(copy(moov, x));
        }
        byte[] mdiaNew = box("mdia", mdiaKids.toArray(new byte[0][]));
        byte[] trak = box("trak", withDur(moov, tkhd, 20, 28, movieDur), edts, mdiaNew);
        return box("moov", withDur(moov, mvhd, 16, 24, movieDur), trak, udta != null && udta.length > 0 ? udta : null);
    }
}
