using System;
using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using Xunit;

namespace Sitrep.Transport.Tests
{
    /// <summary>Which web pages the telemetry socket answers, asked over real sockets with every header written by hand.</summary>
    public class HandshakeRulesTests
    {
        private const string Greeting = "telemetry";
        private const string LocalHost = "127.0.0.1:8090";
        private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

        private sealed class Listening : IDisposable
        {
            private readonly FleckTransportListener _listener = new FleckTransportListener("ws://127.0.0.1:0");
            private int _opened;

            public Listening(string? added = null)
            {
                _listener.Rules = new HandshakeRules(added);
                _listener.ConnectionRefused += Refusals.Enqueue;
                _listener.ClientConnected += connection =>
                {
                    Interlocked.Increment(ref _opened);
                    connection.TrySend(new ArraySegment<byte>(Encoding.UTF8.GetBytes(Greeting)), SendClass.Telemetry);
                };
                _listener.Start();
            }

            public ConcurrentQueue<HandshakeRefusal> Refusals { get; } = new ConcurrentQueue<HandshakeRefusal>();

            public int Opened => Volatile.Read(ref _opened);

            public FleckTransportListener Listener => _listener;

            /// <summary>Everything the server sends for one request: up to the greeting when it opens, up to the close when it does not.</summary>
            public string Ask(string headers, string version = "Sec-WebSocket-Version: 13\r\n", string method = "GET", string body = "")
            {
                using var client = new TcpClient();
                client.Connect(IPAddress.Loopback, _listener.BoundPort);
                client.ReceiveTimeout = (int)Limit.TotalMilliseconds;
                var stream = client.GetStream();
                var request = Encoding.ASCII.GetBytes(
                    method + " / HTTP/1.1\r\n" + headers + "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
                    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" + version + "\r\n" + body);
                stream.Write(request, 0, request.Length);

                var reply = new StringBuilder();
                var buffer = new byte[4096];
                while (!reply.ToString().Contains(Greeting))
                {
                    var read = stream.Read(buffer, 0, buffer.Length);
                    if (read == 0)
                    {
                        break;
                    }

                    reply.Append(Encoding.ASCII.GetString(buffer, 0, read));
                }

                return reply.ToString();
            }

            public void Dispose() => _listener.Stop();
        }

        private static string Headers(string? origin, string? host = LocalHost) =>
            (host == null ? "" : "Host: " + host + "\r\n") + (origin == null ? "" : "Origin: " + origin + "\r\n");

        private static void AssertOpens(Listening server, string headers)
        {
            var reply = server.Ask(headers);
            Assert.StartsWith("HTTP/1.1 101", reply);
            Assert.Contains(Greeting, reply);
            Assert.Empty(server.Refusals);
        }

        private static void AssertRefused(Listening server, string headers, string header, string address)
        {
            var reply = server.Ask(headers);
            Assert.Equal("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", reply);
            Assert.Equal(0, server.Opened);
            var refusal = Assert.Single(server.Refusals);
            Assert.Equal(header, refusal.Header);
            Assert.Equal(address, refusal.Address);
        }

        [Theory]
        [InlineData(null)]
        [InlineData("http://localhost")]
        [InlineData("http://localhost:8080")]
        [InlineData("http://localhost:5173")]
        [InlineData("https://localhost:8443")]
        [InlineData("http://127.0.0.1:8080")]
        [InlineData("http://[::1]:8080")]
        [InlineData("http://[fe80::1]:8080")]
        [InlineData("http://[fd12:3456::1]:8080")]
        [InlineData("http://flight-pc:8080")]
        [InlineData("http://flight-pc.local:8080")]
        [InlineData("http://flight-pc.home.arpa:8080")]
        [InlineData("http://flight-pc.internal:8080")]
        [InlineData("http://flight-pc.localhost:8080")]
        [InlineData("http://flight-pc.lan:8080")]
        [InlineData("http://flight-pc.home:8080")]
        [InlineData("http://flight-pc.localdomain:8080")]
        [InlineData("https://ksp-gonogo.github.io")]
        public void A_page_from_this_network_or_the_public_site_connects(string? origin)
        {
            using var server = new Listening();
            AssertOpens(server, Headers(origin));
        }

        /// <summary>The first and last address of each range that is loopback, private, link-local or in 100.64.0.0/10, and the ones just outside it.</summary>
        [Theory]
        [InlineData(127, 0, 0, 0, true)]
        [InlineData(127, 255, 255, 255, true)]
        [InlineData(126, 255, 255, 255, false)]
        [InlineData(128, 0, 0, 0, false)]
        [InlineData(10, 0, 0, 0, true)]
        [InlineData(10, 255, 255, 255, true)]
        [InlineData(9, 255, 255, 255, false)]
        [InlineData(11, 0, 0, 0, false)]
        [InlineData(172, 16, 0, 0, true)]
        [InlineData(172, 31, 255, 255, true)]
        [InlineData(172, 15, 255, 255, false)]
        [InlineData(172, 32, 0, 0, false)]
        [InlineData(192, 168, 0, 0, true)]
        [InlineData(192, 168, 255, 255, true)]
        [InlineData(192, 167, 255, 255, false)]
        [InlineData(192, 169, 0, 0, false)]
        [InlineData(169, 254, 0, 0, true)]
        [InlineData(169, 254, 255, 255, true)]
        [InlineData(169, 253, 255, 255, false)]
        [InlineData(169, 255, 0, 0, false)]
        [InlineData(100, 64, 0, 0, true)]
        [InlineData(100, 127, 255, 255, true)]
        [InlineData(100, 63, 255, 255, false)]
        [InlineData(100, 128, 0, 0, false)]
        public void A_page_at_an_IP_address_connects_only_from_a_private_range(int a, int b, int c, int d, bool allowed)
        {
            var ip = a + "." + b + "." + c + "." + d;
            foreach (var origin in new[] { "http://" + ip + ":8080", "http://[::ffff:" + ip + "]:8080" })
            {
                using var server = new Listening();
                if (allowed)
                {
                    AssertOpens(server, Headers(origin, ip + ":8090"));
                }
                else
                {
                    AssertRefused(server, Headers(origin), "Origin", origin);
                }
            }
        }

        [Theory]
        [InlineData("https://evil.example")]
        [InlineData("http://evil.example:8080")]
        [InlineData("null")]
        [InlineData("file://")]
        [InlineData("chrome-extension://abcdefgh")]
        [InlineData("http://203.0.113.9")]
        [InlineData("http://172.15.0.1")]
        [InlineData("http://172.32.0.1")]
        [InlineData("http://192.169.0.1")]
        [InlineData("http://[2001:db8::1]")]
        [InlineData("http://[::ffff:203.0.113.9]")]
        [InlineData("http://localhost.evil.example")]
        [InlineData("http://127.0.0.1.evil.example")]
        [InlineData("http://local.evil.example")]
        [InlineData("http://evillocal.example")]
        [InlineData("http://.local")]
        [InlineData("http://localhost@evil.example")]
        [InlineData("http://localhost:8080@evil.example")]
        [InlineData("http://localhost/evil")]
        [InlineData("http://localhost, https://evil.example")]
        [InlineData("http://localhost:99999")]
        [InlineData("http://localhost:")]
        [InlineData("localhost")]
        [InlineData("http://")]
        [InlineData("http://ksp-gonogo.github.io")]
        [InlineData("https://ksp-gonogo.github.io.evil.example")]
        [InlineData("https://evil-ksp-gonogo.github.io")]
        [InlineData("https://ksp-gonogo.github.io:8443")]
        [InlineData("http://flight-pc.fritz.box")]
        [InlineData("http://evil.lan.example")]
        [InlineData("http://evil.home.example")]
        [InlineData("http://evil.localdomain.example")]
        [InlineData("http://evil.home.arpa.example")]
        [InlineData("http://evil.internal.example")]
        [InlineData("http://evil.localhost.example")]
        [InlineData("http://evil.arpa")]
        [InlineData("http://evilhome.arpa")]
        [InlineData("https://flight-pc.example.ts.net")]
        [InlineData("http://flight-pc.example.ts.net:8080")]
        public void A_page_from_anywhere_else_is_refused_before_anything_is_sent(string origin)
        {
            using var server = new Listening();
            AssertRefused(server, Headers(origin), "Origin", origin);
        }

        [Fact]
        public void A_blank_origin_is_refused()
        {
            using var server = new Listening();
            AssertRefused(server, "Host: " + LocalHost + "\r\nOrigin: \r\n", "Origin", "");
        }

        [Fact]
        public void The_older_origin_header_is_read_as_well()
        {
            using var server = new Listening();
            AssertRefused(server, "Host: " + LocalHost + "\r\nSec-WebSocket-Origin: https://evil.example\r\n", "Origin", "https://evil.example");
        }

        [Theory]
        [InlineData("127.0.0.1:8090")]
        [InlineData("localhost:8090")]
        [InlineData("LOCALHOST:8090")]
        [InlineData("[::1]:8090")]
        [InlineData("203.0.113.9:8090")]
        [InlineData("flight-pc:8090")]
        [InlineData("flight-pc.local:8090")]
        [InlineData("flight-pc.local")]
        [InlineData("flight-pc.home.arpa:8090")]
        [InlineData("flight-pc.internal:8090")]
        [InlineData("flight-pc.localhost:8090")]
        [InlineData("flight-pc.lan:8090")]
        [InlineData("flight-pc.home:8090")]
        [InlineData("flight-pc.localdomain:8090")]
        public void A_connection_to_an_IP_address_or_a_local_name_is_answered(string host)
        {
            using var server = new Listening();
            AssertOpens(server, Headers(null, host));
        }

        [Theory]
        [InlineData("rebound.evil.example:8090")]
        [InlineData("localhost.evil.example:8090")]
        [InlineData("127.0.0.1.evil.example:8090")]
        [InlineData("ksp-gonogo.github.io")]
        [InlineData("flight-pc.example.ts.net:8090")]
        [InlineData("evil.lan.example:8090")]
        [InlineData("evil.internal.example:8090")]
        [InlineData("localhost:8090:8090")]
        public void A_connection_to_a_public_name_is_refused_whatever_page_it_came_from(string host)
        {
            using (var server = new Listening())
            {
                AssertRefused(server, Headers(null, host), "Host", host);
            }

            using (var server = new Listening())
            {
                AssertRefused(server, Headers("http://localhost:8080", host), "Host", host);
            }
        }

        [Fact]
        public void A_request_with_no_host_is_refused()
        {
            using var server = new Listening();
            AssertRefused(server, Headers(null, null), "Host", "");
        }

        /// <summary>The server also speaks two older protocols, one of which a page can reach with an ordinary form post.</summary>
        [Theory]
        [InlineData("Sec-WebSocket-Version: 8\r\n", "GET", "")]
        [InlineData("Sec-WebSocket-Key1: 1\r\nSec-WebSocket-Key2: 2\r\n", "GET", "12345678")]
        [InlineData("", "POST", "policy-file-request")]
        public void No_older_protocol_gets_round_the_rules(string version, string method, string body)
        {
            using var server = new Listening();
            var reply = server.Ask(Headers("https://evil.example"), version, method, body);
            Assert.StartsWith("HTTP/1.1 403 ", reply);
            Assert.Equal(0, server.Opened);
        }

        [Theory]
        [InlineData("gonogo.example.com", "https://gonogo.example.com")]
        [InlineData("gonogo.example.com", "http://gonogo.example.com:8080")]
        [InlineData("GoNoGo.example.com", "https://gonogo.example.com")]
        [InlineData("other.example, gonogo.example.com", "https://gonogo.example.com")]
        [InlineData("other.example gonogo.example.com", "https://gonogo.example.com")]
        [InlineData("gonogo.example.com:443", "https://gonogo.example.com")]
        [InlineData("gonogo.example.com:8080", "http://gonogo.example.com:8080")]
        [InlineData("flight-pc.example.ts.net", "https://flight-pc.example.ts.net")]
        [InlineData("203.0.113.9:8080", "http://203.0.113.9:8080")]
        public void An_added_address_connects(string added, string origin)
        {
            using var server = new Listening(added);
            AssertOpens(server, Headers(origin));
        }

        [Theory]
        [InlineData("gonogo.example.com", "https://evil.example")]
        [InlineData("gonogo.example.com", "https://sub.gonogo.example.com")]
        [InlineData("gonogo.example.com:8080", "http://gonogo.example.com:8081")]
        [InlineData("gonogo.example.com:443", "http://gonogo.example.com")]
        [InlineData("*", "https://evil.example")]
        [InlineData("*.example", "https://evil.example")]
        [InlineData("null", "null")]
        public void An_added_address_allows_only_itself(string added, string origin)
        {
            using var server = new Listening(added);
            AssertRefused(server, Headers(origin), "Origin", origin);
        }

        [Fact]
        public void An_added_name_may_also_be_the_name_the_socket_is_reached_by()
        {
            using var server = new Listening("gonogo.example.com");
            AssertOpens(server, Headers("https://gonogo.example.com", "gonogo.example.com:8090"));
        }

        [Fact]
        public void An_entry_that_is_not_an_address_is_reported()
        {
            var rules = new HandshakeRules("https:, *.example.com, gonogo.example.com");
            Assert.Equal(new[] { "https:", "*.example.com" }, rules.Unusable);
        }

        [Fact]
        public void New_rules_apply_from_the_next_connection()
        {
            using var server = new Listening();
            Assert.StartsWith("HTTP/1.1 403 ", server.Ask(Headers("https://gonogo.example.com")));
            server.Listener.Rules = new HandshakeRules("gonogo.example.com");
            Assert.StartsWith("HTTP/1.1 101 ", server.Ask(Headers("https://gonogo.example.com")));
        }

        [Fact]
        public void A_refused_address_is_cut_short_and_cannot_break_the_log()
        {
            using var server = new Listening();
            server.Ask(Headers("https://" + new string('a', 500) + ".example"));
            server.Ask(Headers("https://evil.example/\u001b[31m\t"));
            Assert.Collection(
                server.Refusals,
                first => Assert.Equal(120, first.Address.Length),
                second => Assert.Equal("https://evil.example/?[31m", second.Address));
        }

        [Fact]
        public void A_flood_of_refused_pages_leaves_the_socket_answering()
        {
            using var server = new Listening();
            for (var i = 0; i < 300; i++)
            {
                server.Ask(Headers("https://evil.example"));
            }

            Assert.Equal(300, server.Refusals.Count);
            Assert.StartsWith("HTTP/1.1 101 ", server.Ask(Headers("http://localhost:8080")));
        }
    }
}
