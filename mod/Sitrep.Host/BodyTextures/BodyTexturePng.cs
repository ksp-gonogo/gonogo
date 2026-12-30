using System;
using System.IO;
using System.IO.Compression;
using System.Text;

namespace Sitrep.Host.BodyTextures
{
    /// <summary>
    /// Turns a body's map, as read back from the game, into the PNG the app
    /// draws: an 8-bit RGB equirectangular map with north at the top and east to
    /// the right. Thread-safe and free of any game type, so it runs on a worker.
    /// </summary>
    public static class BodyTexturePng
    {
        private const int BytesIn = 4;
        private const int BytesOut = 3;
        private const int FilterTypes = 5;
        /* Bytes scored between checks against the best filter so far. */
        private const int ScoredBytes = 768;

        private static readonly byte[] Signature = { 0x89, (byte)'P', (byte)'N', (byte)'G', 0x0D, 0x0A, 0x1A, 0x0A };

        private static readonly uint[] CrcTable = BuildCrcTable();

        /// <summary>
        /// Encodes <paramref name="rgba"/>, <paramref name="width"/> by
        /// <paramref name="height"/> RGBA32 pixels with the bottom row first, as
        /// the game reads a texture back. Alpha is dropped.
        ///
        /// <para>The game's scaled-space map is the mirror image of an
        /// equirectangular map with east to the right, so each row is reversed
        /// as well as the row order: the result is the input turned through 180
        /// degrees.</para>
        /// </summary>
        public static byte[] EncodeFromGame(byte[] rgba, int width, int height)
        {
            if (rgba == null) throw new ArgumentNullException(nameof(rgba));
            if (width <= 0 || height <= 0) throw new ArgumentOutOfRangeException(nameof(width), "a map has at least one pixel");
            if (rgba.Length < (long)width * height * BytesIn)
            {
                throw new ArgumentException("the pixels are fewer than " + width + " by " + height, nameof(rgba));
            }

            using var png = new MemoryStream();
            png.Write(Signature, 0, Signature.Length);
            WriteChunk(png, "IHDR", Header(width, height));
            WriteChunk(png, "IDAT", Compress(rgba, width, height));
            WriteChunk(png, "IEND", Array.Empty<byte>());
            return png.ToArray();
        }

        private static byte[] Header(int width, int height)
        {
            var h = new byte[13];
            WriteBigEndian(h, 0, (uint)width);
            WriteBigEndian(h, 4, (uint)height);
            h[8] = 8; // bits per channel
            h[9] = 2; // truecolour, RGB
            return h;
        }

        /*
         * PNG wants a zlib stream: a two-byte header, raw deflate, then the
         * Adler-32 of the uncompressed bytes. DeflateStream writes only the
         * middle part.
         */
        private static byte[] Compress(byte[] rgba, int width, int height)
        {
            var stride = width * BytesOut;
            /* Each row starts after one pixel of zeros, which is what PNG's filters read to the left of the first pixel. */
            var previous = new byte[BytesOut + stride];
            var current = new byte[BytesOut + stride];
            var candidate = new byte[stride + 1];
            var best = new byte[stride + 1];
            byte bestType = 0;
            uint adlerA = 1, adlerB = 0;

            using var zlib = new MemoryStream();
            zlib.WriteByte(0x78);
            zlib.WriteByte(0xDA);
            using (var deflate = new DeflateStream(zlib, CompressionLevel.Optimal, true))
            {
                for (var y = 0; y < height; y++)
                {
                    var sourceRow = height - 1 - y;
                    var rowStart = sourceRow * width * BytesIn;
                    for (var x = 0; x < width; x++)
                    {
                        var s = rowStart + (width - 1 - x) * BytesIn;
                        var d = BytesOut + x * BytesOut;
                        current[d] = rgba[s];
                        current[d + 1] = rgba[s + 1];
                        current[d + 2] = rgba[s + 2];
                    }

                    /*
                     * The filter that won the row above usually wins again, so it
                     * is scored first and the rest stop as soon as they are worse.
                     * A tie still goes to the lower filter type.
                     */
                    var first = bestType;
                    var bestScore = Filter(first, current, previous, best, long.MaxValue);
                    for (byte type = 0; type < FilterTypes; type++)
                    {
                        if (type == first) continue;
                        var score = Filter(type, current, previous, candidate, bestScore);
                        if (score < bestScore || (score == bestScore && type < bestType))
                        {
                            bestScore = score;
                            bestType = type;
                            var kept = best;
                            best = candidate;
                            candidate = kept;
                        }
                    }

                    deflate.Write(best, 0, best.Length);
                    Adler(best, ref adlerA, ref adlerB);
                    var swap = previous;
                    previous = current;
                    current = swap;
                }
            }

            var adler = (adlerB << 16) | adlerA;
            var tail = new byte[4];
            WriteBigEndian(tail, 0, adler);
            zlib.Write(tail, 0, 4);
            return zlib.ToArray();
        }

        /*
         * Filters one row with the given PNG filter type into `into` (type byte
         * first) and scores it by the sum of absolute signed bytes, the usual
         * heuristic for picking one. Gives up once the score passes `limit`,
         * leaving `into` part written. One loop per type, since a choice made
         * per byte costs several times the arithmetic on the game's runtime.
         */
        private static long Filter(byte type, byte[] row, byte[] above, byte[] into, long limit)
        {
            into[0] = type;
            long score = 0;
            for (var start = BytesOut; start < row.Length && score <= limit; start += ScoredBytes)
            {
                var end = Math.Min(row.Length, start + ScoredBytes);
                score += type switch
                {
                    0 => None(row, into, start, end),
                    1 => Sub(row, into, start, end),
                    2 => Up(row, above, into, start, end),
                    3 => Average(row, above, into, start, end),
                    _ => Paeth(row, above, into, start, end),
                };
            }
            return score;
        }

        /* The size of a byte read as signed. */
        private static int Magnitude(byte value)
        {
            int signed = (sbyte)value;
            var sign = signed >> 31;
            return (signed ^ sign) - sign;
        }

        private static int None(byte[] row, byte[] into, int start, int end)
        {
            var score = 0;
            for (var i = start; i < end; i++)
            {
                var value = row[i];
                into[i - BytesOut + 1] = value;
                score += Magnitude(value);
            }
            return score;
        }

        private static int Sub(byte[] row, byte[] into, int start, int end)
        {
            var score = 0;
            for (var i = start; i < end; i++)
            {
                var value = (byte)(row[i] - row[i - BytesOut]);
                into[i - BytesOut + 1] = value;
                score += Magnitude(value);
            }
            return score;
        }

        private static int Up(byte[] row, byte[] above, byte[] into, int start, int end)
        {
            var score = 0;
            for (var i = start; i < end; i++)
            {
                var value = (byte)(row[i] - above[i]);
                into[i - BytesOut + 1] = value;
                score += Magnitude(value);
            }
            return score;
        }

        private static int Average(byte[] row, byte[] above, byte[] into, int start, int end)
        {
            var score = 0;
            for (var i = start; i < end; i++)
            {
                var value = (byte)(row[i] - ((row[i - BytesOut] + above[i]) >> 1));
                into[i - BytesOut + 1] = value;
                score += Magnitude(value);
            }
            return score;
        }

        private static int Paeth(byte[] row, byte[] above, byte[] into, int start, int end)
        {
            var score = 0;
            for (var i = start; i < end; i++)
            {
                int a = row[i - BytesOut];
                int b = above[i];
                int c = above[i - BytesOut];
                var pa = b - c;
                var pb = a - c;
                var pc = pa + pb;
                pa = pa < 0 ? -pa : pa;
                pb = pb < 0 ? -pb : pb;
                pc = pc < 0 ? -pc : pc;
                var predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
                var value = (byte)(row[i] - predicted);
                into[i - BytesOut + 1] = value;
                score += Magnitude(value);
            }
            return score;
        }

        private static void Adler(byte[] bytes, ref uint a, ref uint b)
        {
            const uint Mod = 65521;
            var i = 0;
            while (i < bytes.Length)
            {
                /* 5552 bytes is the most that can be summed before b can overflow 32 bits. */
                var end = Math.Min(bytes.Length, i + 5552);
                for (; i < end; i++)
                {
                    a += bytes[i];
                    b += a;
                }
                a %= Mod;
                b %= Mod;
            }
        }

        private static void WriteChunk(Stream png, string type, byte[] data)
        {
            var length = new byte[4];
            WriteBigEndian(length, 0, (uint)data.Length);
            png.Write(length, 0, 4);
            var typeBytes = Encoding.ASCII.GetBytes(type);
            png.Write(typeBytes, 0, 4);
            png.Write(data, 0, data.Length);
            var crc = Crc(0xFFFFFFFFu, typeBytes);
            crc = Crc(crc, data) ^ 0xFFFFFFFFu;
            var crcBytes = new byte[4];
            WriteBigEndian(crcBytes, 0, crc);
            png.Write(crcBytes, 0, 4);
        }

        private static uint Crc(uint crc, byte[] bytes)
        {
            foreach (var b in bytes)
            {
                crc = CrcTable[(crc ^ b) & 0xFF] ^ (crc >> 8);
            }
            return crc;
        }

        private static uint[] BuildCrcTable()
        {
            var table = new uint[256];
            for (uint n = 0; n < 256; n++)
            {
                var c = n;
                for (var k = 0; k < 8; k++)
                {
                    c = (c & 1) != 0 ? 0xEDB88320u ^ (c >> 1) : c >> 1;
                }
                table[n] = c;
            }
            return table;
        }

        private static void WriteBigEndian(byte[] into, int at, uint value)
        {
            into[at] = (byte)(value >> 24);
            into[at + 1] = (byte)(value >> 16);
            into[at + 2] = (byte)(value >> 8);
            into[at + 3] = (byte)value;
        }
    }
}
