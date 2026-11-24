using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;

namespace Sitrep.Host.BodyBiomes
{
    /// <summary>One biome of a body's map: its name and the colour that paints it, as the game's float values.</summary>
    public sealed class BiomeAttribute
    {
        public BiomeAttribute(string name, float r, float g, float b, float a)
        {
            Name = name ?? "";
            R = r;
            G = g;
            B = b;
            A = a;
        }

        public string Name { get; }

        public float R { get; }

        public float G { get; }

        public float B { get; }

        public float A { get; }
    }

    /// <summary>What the game holds about a body's biome map besides its pixels.</summary>
    public sealed class BiomeMapDescription
    {
        public BiomeMapDescription(
            string body,
            int width,
            int height,
            int bytesPerPixel,
            bool exactSearch,
            float nonExactThreshold,
            float neighborColorThresh,
            IReadOnlyList<BiomeAttribute> attributes)
        {
            Body = body ?? throw new ArgumentNullException(nameof(body));
            Width = width;
            Height = height;
            BytesPerPixel = bytesPerPixel;
            ExactSearch = exactSearch;
            NonExactThreshold = nonExactThreshold;
            NeighborColorThresh = neighborColorThresh;
            Attributes = attributes ?? throw new ArgumentNullException(nameof(attributes));
        }

        public string Body { get; }

        public int Width { get; }

        public int Height { get; }

        /// <summary>Bytes per pixel in the game's data: 3 for an RGB map, where alpha reads as 1.</summary>
        public int BytesPerPixel { get; }

        public bool ExactSearch { get; }

        public float NonExactThreshold { get; }

        public float NeighborColorThresh { get; }

        public IReadOnlyList<BiomeAttribute> Attributes { get; }
    }

    /// <summary>
    /// A body's biome map as the three binary-lane segments it is sent in: a
    /// UTF-8 JSON header, the palette, and the pixels as runs.
    /// </summary>
    public sealed class BiomeMapFrame
    {
        public BiomeMapFrame(byte[] header, byte[] palette, byte[] runs, string contentHash, int runCount)
        {
            Header = header;
            Palette = palette;
            Runs = runs;
            ContentHash = contentHash;
            RunCount = runCount;
        }

        /// <summary>UTF-8 JSON: the map's size, settings, biomes, palette length, run count and content hash.</summary>
        public byte[] Header { get; }

        /// <summary>Four bytes (red, green, blue, alpha) for each distinct pixel colour, in the order first met.</summary>
        public byte[] Palette { get; }

        /// <summary>For each row from the first, pairs of varints: a palette index and how many pixels in a row share it.</summary>
        public byte[] Runs { get; }

        /// <summary>Names this exact map, so a client that holds it already can keep what it has.</summary>
        public string ContentHash { get; }

        /// <summary>How many index and length pairs <see cref="Runs"/> holds.</summary>
        public int RunCount { get; }

        /// <summary>The segments in the order the binary lane sends them.</summary>
        public byte[][] Segments => new[] { Header, Palette, Runs };
    }

    /// <summary>
    /// Packs a biome map's pixels a row at a time: the distinct colours into a
    /// palette and each row into runs of one palette index. The game's lookup
    /// reads the four pixels around a point and tests each against the biome
    /// colours, so the pixels are kept exactly as the game holds them, never
    /// resampled and never snapped to the nearest biome colour.
    /// </summary>
    public sealed class BiomeMapEncoder
    {
        private readonly int _width;
        private readonly int _height;
        private readonly Dictionary<uint, int> _palette = new Dictionary<uint, int>();
        private readonly List<byte> _paletteBytes = new List<byte>();
        private readonly MemoryStream _runs = new MemoryStream();
        private int _runCount;
        private int _rows;

        public BiomeMapEncoder(int width, int height)
        {
            if (width <= 0 || height <= 0)
            {
                throw new ArgumentOutOfRangeException(nameof(width), "a map has a size");
            }
            _width = width;
            _height = height;
        }

        /// <summary>How many rows have been added.</summary>
        public int RowsAdded => _rows;

        /// <summary>True once every row has been added.</summary>
        public bool Complete => _rows >= _height;

        /// <summary>Adds the next row: <see cref="BiomeMapEncoder"/>'s width of pixels, each packed red, green, blue, alpha from the high byte down.</summary>
        public void AddRow(uint[] pixels)
        {
            if (pixels == null || pixels.Length < _width)
            {
                throw new ArgumentException("a row holds one pixel per column", nameof(pixels));
            }
            if (Complete)
            {
                throw new InvalidOperationException("every row of the map has been added");
            }

            var previous = -1;
            var run = 0;
            for (var x = 0; x < _width; x++)
            {
                var key = pixels[x];
                if (!_palette.TryGetValue(key, out var index))
                {
                    index = _palette.Count;
                    _palette[key] = index;
                    _paletteBytes.Add((byte)(key >> 24));
                    _paletteBytes.Add((byte)(key >> 16));
                    _paletteBytes.Add((byte)(key >> 8));
                    _paletteBytes.Add((byte)key);
                }

                if (index == previous)
                {
                    run++;
                    continue;
                }
                if (run > 0)
                {
                    EmitRun(previous, run);
                }
                previous = index;
                run = 1;
            }
            if (run > 0)
            {
                EmitRun(previous, run);
            }
            _rows++;
        }

        private void EmitRun(int index, int run)
        {
            WriteVarint((uint)index);
            WriteVarint((uint)run);
            _runCount++;
        }

        private void WriteVarint(uint value)
        {
            while (value >= 0x80)
            {
                _runs.WriteByte((byte)(value | 0x80));
                value >>= 7;
            }
            _runs.WriteByte((byte)value);
        }

        /// <summary>The finished frame for <paramref name="description"/>, once every row has been added.</summary>
        public BiomeMapFrame Finish(BiomeMapDescription description)
        {
            if (description == null)
            {
                throw new ArgumentNullException(nameof(description));
            }
            if (!Complete)
            {
                throw new InvalidOperationException("the map is not complete: " + _rows + " of " + _height + " rows added");
            }

            var palette = _paletteBytes.ToArray();
            var runs = _runs.ToArray();
            var body = Header(description, palette.Length / 4, _runCount, null);
            string hash;
            using (var sha = SHA256.Create())
            {
                sha.TransformBlock(body, 0, body.Length, null, 0);
                sha.TransformBlock(palette, 0, palette.Length, null, 0);
                sha.TransformFinalBlock(runs, 0, runs.Length);
                hash = ToHex(sha.Hash!, 8);
            }
            return new BiomeMapFrame(Header(description, palette.Length / 4, _runCount, hash), palette, runs, hash, _runCount);
        }

        private static string ToHex(byte[] bytes, int count)
        {
            var sb = new StringBuilder(count * 2);
            for (var i = 0; i < count; i++)
            {
                sb.Append(bytes[i].ToString("x2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        /* A float32 is written as the double it widens to, with every digit it needs, so a reader that rounds to float32 gets the game's value back. */
        private static string Float(float value) => ((double)value).ToString("R", CultureInfo.InvariantCulture);

        private static void Quote(StringBuilder sb, string text)
        {
            sb.Append('"');
            foreach (var c in text)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            sb.Append('"');
        }

        private static byte[] Header(BiomeMapDescription d, int paletteLength, int runCount, string? hash)
        {
            var sb = new StringBuilder();
            sb.Append("{\"body\":");
            Quote(sb, d.Body);
            sb.Append(",\"width\":").Append(d.Width.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"height\":").Append(d.Height.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"bytesPerPixel\":").Append(d.BytesPerPixel.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"exactSearch\":").Append(d.ExactSearch ? "true" : "false");
            sb.Append(",\"nonExactThreshold\":").Append(Float(d.NonExactThreshold));
            sb.Append(",\"neighborColorThresh\":").Append(Float(d.NeighborColorThresh));
            sb.Append(",\"paletteLength\":").Append(paletteLength.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"runCount\":").Append(runCount.ToString(CultureInfo.InvariantCulture));
            sb.Append(",\"attributes\":[");
            for (var i = 0; i < d.Attributes.Count; i++)
            {
                var a = d.Attributes[i];
                if (i > 0)
                {
                    sb.Append(',');
                }
                sb.Append("{\"name\":");
                Quote(sb, a.Name);
                sb.Append(",\"color\":[").Append(Float(a.R)).Append(',').Append(Float(a.G)).Append(',').Append(Float(a.B)).Append(',').Append(Float(a.A)).Append("]}");
            }
            sb.Append(']');
            if (hash != null)
            {
                sb.Append(",\"contentHash\":\"").Append(hash).Append('"');
            }
            sb.Append('}');
            return Encoding.UTF8.GetBytes(sb.ToString());
        }
    }
}
