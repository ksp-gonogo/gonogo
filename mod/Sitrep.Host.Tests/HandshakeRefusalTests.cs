using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;
using Sitrep.Host.Settings;
using Sitrep.Transport;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>What the engine does with the address rules: the setting that widens them, and the line it writes when they refuse.</summary>
    public class HandshakeRefusalTests
    {
        private const string Row = "SOCKET/allowedAddresses";
        private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);

        private static SettingsStore StoreHolding(string? allowed)
        {
            var document = new SettingsDocument();
            if (allowed != null)
            {
                document.Set(Row, allowed);
            }

            return new SettingsStore(new InMemorySettingsStore(document));
        }

        private static async Task<bool> OpensFrom(ChannelEngine engine, string origin)
        {
            using var deadline = new CancellationTokenSource(Limit);
            using var socket = new ClientWebSocket();
            socket.Options.SetRequestHeader("Origin", origin);
            try
            {
                await socket.ConnectAsync(new Uri("ws://127.0.0.1:" + engine.BoundPort + "/"), deadline.Token);
                return true;
            }
            catch (WebSocketException)
            {
                return false;
            }
        }

        private static ChannelEngine Started(ConcurrentQueue<string> log, SettingsStore? settings = null)
        {
            var engine = new ChannelEngine("ws://127.0.0.1:0");
            engine.SetDiagnosticLog(log.Enqueue, _ => { });
            if (settings != null)
            {
                engine.Settings = settings;
            }

            engine.Start();
            return engine;
        }

        [Fact]
        public async Task A_page_from_another_site_is_refused_with_one_line_that_names_it_and_the_setting()
        {
            var log = new ConcurrentQueue<string>();
            using var engine = Started(log);

            for (var i = 0; i < 20; i++)
            {
                Assert.False(await OpensFrom(engine, "https://evil.example"));
            }

            var line = Assert.Single(log);
            Assert.Contains("https://evil.example", line);
            Assert.Contains("allowedAddresses in the SOCKET block", line);
            Assert.Contains("gonogo.cfg", line);
        }

        [Fact]
        public async Task The_setting_adds_an_address_and_no_other()
        {
            var log = new ConcurrentQueue<string>();
            using var engine = Started(log, StoreHolding("gonogo.example.com"));

            Assert.True(await OpensFrom(engine, "https://gonogo.example.com"));
            Assert.True(await OpensFrom(engine, "http://localhost:8080"));
            Assert.False(await OpensFrom(engine, "https://evil.example"));
        }

        [Fact]
        public void An_entry_that_allows_nothing_is_named_in_the_log()
        {
            var log = new ConcurrentQueue<string>();
            using var engine = Started(log, StoreHolding("https:"));

            Assert.Contains("\"https:\"", Assert.Single(log));
        }

        /// <summary>A connected page may save settings, so this row must not be one of the ones it can save.</summary>
        [Fact]
        public void The_setting_cannot_be_saved_through_the_socket()
        {
            var settings = StoreHolding(null);
            using var engine = Started(new ConcurrentQueue<string>(), settings);

            Assert.NotNull(settings.RefusalToSave(Row, "evil.example"));
            Assert.DoesNotContain(settings.DeclaredRows, row => row.Path == Row);
        }

        [Fact]
        public void A_page_that_keeps_trying_writes_one_line_an_interval()
        {
            var now = 0.0;
            var log = new HandshakeRefusalLog(() => now);
            var lines = new List<string>();
            for (; now < 3 * HandshakeRefusalLog.IntervalSeconds; now++)
            {
                if (log.LineFor(Refused("https://evil.example")) is string line)
                {
                    lines.Add(line);
                }
            }

            Assert.Equal(3, lines.Count);
            Assert.EndsWith("(599 more since the last line)", lines[1]);
        }

        [Fact]
        public void Pages_under_many_names_share_one_line_after_the_first_few()
        {
            var log = new HandshakeRefusalLog(() => 0);
            var lines = Enumerable.Range(0, 5000)
                .Select(i => log.LineFor(Refused("https://a" + i + ".example")))
                .Count(line => line != null);

            Assert.Equal(HandshakeRefusalLog.AddressesNamed + 1, lines);
        }

        [Fact]
        public void A_refused_host_name_is_described_as_one()
        {
            var refusal = new HandshakeRules().RefusalOf(null, "rebound.evil.example:8090")!;
            Assert.StartsWith(
                "refused a connection addressed to rebound.evil.example:8090, which is not an IP address or a local name.",
                new HandshakeRefusalLog().LineFor(refusal));
        }

        private static HandshakeRefusal Refused(string origin) => new HandshakeRules().RefusalOf(origin, "localhost:8090")!;
    }
}
