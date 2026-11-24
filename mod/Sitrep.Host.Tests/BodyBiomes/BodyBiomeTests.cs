using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Sitrep.Host.BodyBiomes;
using Xunit;

namespace Sitrep.Host.Tests.BodyBiomes
{
    public sealed class BodyBiomeTests
    {
        private static uint Rgba(byte r, byte g, byte b, byte a = 255) =>
            ((uint)r << 24) | ((uint)g << 16) | ((uint)b << 8) | a;

        private static readonly uint Red = Rgba(255, 0, 0);
        private static readonly uint Blue = Rgba(0, 0, 255);
        private static readonly uint Grey = Rgba(128, 128, 128);

        private static BiomeMapDescription Describe(int width, int height, string body = "Kerbin") =>
            new BiomeMapDescription(
                body, width, height, 3, exactSearch: false, nonExactThreshold: -1f, neighborColorThresh: 1f / 128f,
                new List<BiomeAttribute>
                {
                    new BiomeAttribute("Water", 0f, 0f, 0f, 1f),
                    new BiomeAttribute("Grass \"lands\"", 0.2f, 0.7333333f, 0.1f, 1f),
                });

        /* The decode a client does: palette bytes, then runs of palette index and length for each row. */
        private static uint[][] Decode(BiomeMapFrame frame, int width, int height)
        {
            var palette = new uint[frame.Palette.Length / 4];
            for (var i = 0; i < palette.Length; i++)
            {
                palette[i] = ((uint)frame.Palette[i * 4] << 24) | ((uint)frame.Palette[i * 4 + 1] << 16)
                    | ((uint)frame.Palette[i * 4 + 2] << 8) | frame.Palette[i * 4 + 3];
            }
            var at = 0;
            uint Varint()
            {
                uint value = 0;
                var shift = 0;
                while (true)
                {
                    var b = frame.Runs[at++];
                    value |= (uint)(b & 0x7f) << shift;
                    if ((b & 0x80) == 0)
                    {
                        return value;
                    }
                    shift += 7;
                }
            }
            var rows = new uint[height][];
            for (var y = 0; y < height; y++)
            {
                rows[y] = new uint[width];
                var x = 0;
                while (x < width)
                {
                    var index = (int)Varint();
                    var run = (int)Varint();
                    for (var i = 0; i < run; i++)
                    {
                        rows[y][x++] = palette[index];
                    }
                }
            }
            Assert.Equal(frame.Runs.Length, at);
            return rows;
        }

        [Fact]
        public void The_runs_decode_to_exactly_the_pixels_that_went_in()
        {
            var rng = new Random(7);
            var width = 300;
            var height = 40;
            var colours = new[] { Red, Blue, Grey, Rgba(1, 2, 3), Rgba(255, 255, 255, 0) };
            var source = new uint[height][];
            var encoder = new BiomeMapEncoder(width, height);
            for (var y = 0; y < height; y++)
            {
                source[y] = new uint[width];
                var x = 0;
                while (x < width)
                {
                    var run = Math.Min(width - x, rng.Next(1, 150));
                    var c = colours[rng.Next(colours.Length)];
                    for (var i = 0; i < run; i++)
                    {
                        source[y][x++] = c;
                    }
                }
                encoder.AddRow(source[y]);
            }

            var frame = encoder.Finish(Describe(width, height));
            var decoded = Decode(frame, width, height);
            for (var y = 0; y < height; y++)
            {
                Assert.Equal(source[y], decoded[y]);
            }
        }

        [Fact]
        public void A_run_is_a_stretch_of_one_colour_in_a_row_and_never_crosses_a_row()
        {
            var encoder = new BiomeMapEncoder(4, 2);
            encoder.AddRow(new[] { Red, Red, Blue, Blue });
            encoder.AddRow(new[] { Blue, Blue, Blue, Blue });
            var frame = encoder.Finish(Describe(4, 2));
            Assert.Equal(3, frame.RunCount);
            Assert.Equal(new byte[] { 0, 2, 1, 2, 1, 4 }, frame.Runs);
        }

        [Fact]
        public void A_run_longer_than_a_byte_takes_two_bytes_of_length()
        {
            var encoder = new BiomeMapEncoder(4096, 1);
            encoder.AddRow(Enumerable.Repeat(Red, 4096).ToArray());
            var frame = encoder.Finish(Describe(4096, 1));
            Assert.Equal(new byte[] { 0, 0x80, 0x20 }, frame.Runs);
        }

        [Fact]
        public void The_palette_keeps_every_distinct_colour_in_the_order_it_was_met_including_off_palette_ones()
        {
            var encoder = new BiomeMapEncoder(3, 1);
            encoder.AddRow(new[] { Blue, Rgba(9, 9, 9), Blue });
            var frame = encoder.Finish(Describe(3, 1));
            Assert.Equal(new byte[] { 0, 0, 255, 255, 9, 9, 9, 255 }, frame.Palette);
        }

        [Fact]
        public void The_header_carries_the_settings_and_the_biome_colours_as_the_games_own_floats()
        {
            var encoder = new BiomeMapEncoder(1, 1);
            encoder.AddRow(new[] { Red });
            var frame = encoder.Finish(Describe(1, 1));
            var header = Encoding.UTF8.GetString(frame.Header);
            Assert.Contains("\"body\":\"Kerbin\"", header);
            Assert.Contains("\"width\":1,\"height\":1,\"bytesPerPixel\":3,\"exactSearch\":false", header);
            Assert.Contains("\"nonExactThreshold\":-1,", header);
            Assert.Contains("\"neighborColorThresh\":0.0078125,", header);
            Assert.Contains("\"name\":\"Grass \\\"lands\\\"\"", header);
            /* Read back as a float32 the way the client does, the number is the game's value. */
            var colour = (double)0.7333333f;
            Assert.Contains(colour.ToString("R", System.Globalization.CultureInfo.InvariantCulture), header);
            Assert.Contains("\"contentHash\":\"" + frame.ContentHash + "\"", header);
        }

        [Fact]
        public void The_content_hash_names_the_map_and_changes_with_any_pixel_or_setting()
        {
            BiomeMapFrame Make(uint last, float thresh = 1f / 128f)
            {
                var e = new BiomeMapEncoder(3, 1);
                e.AddRow(new[] { Red, Blue, last });
                var d = Describe(3, 1);
                return e.Finish(new BiomeMapDescription(d.Body, 3, 1, 3, false, -1f, thresh, d.Attributes));
            }
            Assert.Equal(Make(Red).ContentHash, Make(Red).ContentHash);
            Assert.NotEqual(Make(Red).ContentHash, Make(Blue).ContentHash);
            Assert.NotEqual(Make(Red).ContentHash, Make(Red, 1f / 1024f).ContentHash);
        }

        [Fact]
        public void A_map_cannot_be_finished_before_every_row_is_in_or_have_a_row_added_past_its_height()
        {
            var encoder = new BiomeMapEncoder(2, 2);
            encoder.AddRow(new[] { Red, Red });
            Assert.Throws<InvalidOperationException>(() => encoder.Finish(Describe(2, 2)));
            encoder.AddRow(new[] { Red, Red });
            Assert.Throws<InvalidOperationException>(() => encoder.AddRow(new[] { Red, Red }));
        }

        private sealed class FakeRead : IBodyBiomeRead
        {
            private readonly uint[][] _rows;

            public FakeRead(string body, uint[][] rows)
            {
                _rows = rows;
                Description = Describe(rows[0].Length, rows.Length, body);
            }

            public BiomeMapDescription Description { get; }

            public int RowsRead { get; private set; }

            public void ReadRow(int y, uint[] row)
            {
                RowsRead++;
                Array.Copy(_rows[y], row, row.Length);
            }
        }

        private sealed class FakeSource : IBodyBiomeSource
        {
            public bool BodiesLoaded { get; set; } = true;

            public Dictionary<string, FakeRead> Maps { get; } = new Dictionary<string, FakeRead>();

            public IBodyBiomeRead? Open(string body, out string reason)
            {
                if (!Maps.TryGetValue(body, out var read))
                {
                    reason = "no map";
                    return null;
                }
                reason = "";
                return read;
            }
        }

        private static uint[][] Rows(int width, int height) =>
            Enumerable.Range(0, height).Select(_ => Enumerable.Repeat(Red, width).ToArray()).ToArray();

        [Fact]
        public void A_big_map_is_read_in_slices_of_a_few_rows_a_tick()
        {
            var source = new FakeSource();
            var height = BodyBiomeServer.RowsPerTick * 2 + 5;
            source.Maps["Kerbin"] = new FakeRead("Kerbin", Rows(8, height));
            var server = new BodyBiomeServer(source);
            server.Ask("Kerbin");

            Assert.Empty(server.Tick(0));
            Assert.Equal(BodyBiomeServer.RowsPerTick, source.Maps["Kerbin"].RowsRead);
            Assert.Empty(server.Tick(1));
            var done = server.Tick(2);
            Assert.Single(done);
            Assert.Equal("Kerbin", done[0].Body);
            Assert.NotNull(done[0].Frame);
            Assert.Equal(height, source.Maps["Kerbin"].RowsRead);
            Assert.Empty(server.Tick(3));
        }

        [Fact]
        public void A_body_with_no_readable_map_is_answered_with_no_frame_and_the_reason_is_logged()
        {
            var source = new FakeSource();
            var log = new List<string>();
            var server = new BodyBiomeServer(source, log.Add);
            server.Ask("Jool");
            var done = server.Tick(0);
            Assert.Single(done);
            Assert.Null(done[0].Frame);
            Assert.Contains(log, l => l.Contains("Jool") && l.Contains("no map"));
        }

        [Fact]
        public void A_request_waits_for_the_game_to_build_its_bodies_and_is_served_once()
        {
            var source = new FakeSource { BodiesLoaded = false };
            source.Maps["Mun"] = new FakeRead("Mun", Rows(4, 4));
            var log = new List<string>();
            var server = new BodyBiomeServer(source, log.Add);
            server.Ask("Mun");
            server.Ask("Mun");
            Assert.Empty(server.Tick(0));
            Assert.Empty(server.Tick(1));
            Assert.Single(log);
            source.BodiesLoaded = true;
            Assert.Single(server.Tick(2));
            server.Ask("Mun");
            Assert.Empty(server.Tick(3));
            Assert.Equal(4, source.Maps["Mun"].RowsRead);
        }

        [Fact]
        public void The_topic_is_the_body_name_under_the_namespace_and_a_key_that_is_not_one_is_refused()
        {
            Assert.Equal("bodies.biomes.Kerbin", BodyBiomeWire.Topic("Kerbin"));
            Assert.True(BodyBiomeWire.TryParseKey("Kerbin", out var body));
            Assert.Equal("Kerbin", body);
            Assert.False(BodyBiomeWire.TryParseKey("Kerbin.extra", out _));
            Assert.False(BodyBiomeWire.TryParseKey("", out _));
        }
    }
}
