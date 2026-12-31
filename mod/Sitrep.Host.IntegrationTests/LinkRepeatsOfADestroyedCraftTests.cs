using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host.CommandCentres;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft that goes out of contact and is then destroyed goes on being
    /// reported out of contact. Each of those reports reaches a command centre
    /// one of that centre's own signal delays after the instant it describes,
    /// although there is no craft and no path left to measure a delay from. A
    /// command centre is never sent the connected copy of the link report that is
    /// recorded for the crew aboard, whether its row changes because the craft is
    /// destroyed or because contact returns.
    /// </summary>
    public class LinkRepeatsOfADestroyedCraftTests
    {
        private const string Home = "ground:Cape";
        private const string Other = "vessel:Other";
        private const double HomeDelay = 60.0;
        private const double OtherDelay = 90.0;
        private const double LostUt = 1000.0;
        /// <summary>When the centres' rows stop saying there is no route: the craft is destroyed, or contact returns.</summary>
        private const double ChangeUt = LostUt + 10.0;

        private const double EndUt = ChangeUt + 240.0;
        private const string Link = ChannelEngine.ConnectivityMetaTopic;

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task EveryReportArrivesOneOfTheCentresOwnDelaysAfterItsOwnTime(bool destroyed)
        {
            var game = new Game();
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterCommandCentreSource(new SeatSource(Home));
            engine.RegisterCommandCentreSource(new SeatSource(Other));
            engine.RegisterUplink(new CommsLikeUplink(game));
            engine.Start();
            try
            {
                Tick(engine, game, 0.0);
                await using var home = await SeatAsync(engine, Home);
                await using var other = await SeatAsync(engine, Other);
                var atHome = new Seated(engine, home, HomeDelay);
                var atOther = new Seated(engine, other, OtherDelay);

                engine.SetActiveVesselDelays(new Dictionary<string, double> { [Home] = HomeDelay, [Other] = OtherDelay });
                for (var ut = 1.0; ut < LostUt; ut += 100.0)
                {
                    Tick(engine, game, ut);
                }
                Tick(engine, game, LostUt - 1.0);

                // No path, so the centre passes write no row and mark both centres as unable to reach the craft.
                game.Connected = false;
                engine.SetActiveVesselDelays(new Dictionary<string, double>());
                var node = new[] { ChannelEngine.NodeId };
                engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>> { [Home] = node, [Other] = node });

                // Read either side of when each centre is due the loss and the first repeats, so a report sent early is caught.
                var reads = new HashSet<double> { 59.0, 61.0, 89.0, 91.0, 119.0, 121.0, 149.0, 151.0, EndUt - LostUt };
                for (var ut = LostUt; ut <= EndUt; ut += 1.0)
                {
                    if (ut == ChangeUt)
                    {
                        if (destroyed)
                        {
                            game.Destroyed = true;
                        }
                        else
                        {
                            game.Connected = true;
                            engine.SetActiveVesselDelays(new Dictionary<string, double> { [Home] = HomeDelay, [Other] = OtherDelay });
                        }
                        engine.SetUnroutable(new Dictionary<string, IReadOnlyCollection<string>>());
                    }
                    Tick(engine, game, ut);
                    if (reads.Contains(ut - LostUt))
                    {
                        await atHome.ReadAsync(ut);
                        await atOther.ReadAsync(ut);
                    }
                }

                foreach (var centre in new[] { atHome, atOther })
                {
                    var down = centre.Reports.Where(r => !r.Connected).ToList();
                    Assert.All(down, r => Assert.Equal(centre.Delay, r.DeliveredAt - r.ValidAt, 3));
                    Assert.All(down, r => Assert.True(r.ReadAtUt >= r.ValidAt + centre.Delay, $"{r.ValidAt} read at {r.ReadAtUt}"));
                    Assert.Equal(LostUt, down.Min(r => r.ValidAt));

                    var downUntil = destroyed ? double.PositiveInfinity : ChangeUt;
                    Assert.DoesNotContain(centre.Reports, r => r.Connected && r.ValidAt >= LostUt && r.ValidAt < downUntil);
                    if (!destroyed)
                    {
                        Assert.Contains(centre.Reports, r => r.Connected && r.ValidAt >= ChangeUt);
                        continue;
                    }

                    // Everything the craft's destruction was followed by that is due by now has arrived.
                    var due = game.DownReports.Where(ut => ut + centre.Delay <= EndUt).ToList();
                    Assert.Contains(due, ut => ut > ChangeUt);
                    Assert.Contains(down, r => r.ValidAt > ChangeUt);
                    Assert.True(down.Max(r => r.ValidAt) >= due.Max() - CommsLikeUplink.KeyframeSeconds, $"last {down.Max(r => r.ValidAt)} of {due.Max()}");
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        private static void Tick(ChannelEngine engine, Game game, double ut)
        {
            var values = new Dictionary<string, object?>();
            if (game.Destroyed)
            {
                values[VesselViewProvider.DestroyedActiveVesselKey] = "A";
            }
            else
            {
                values["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = "A" },
                };
            }
            engine.TickAndWait(ut, new KspSnapshot { Ut = ut, Values = values }, TestBudgets.Op);
        }

        private static async Task<TestClient> SeatAsync(ChannelEngine engine, string centre)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
            await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = centre }));
            Assert.Equal("subscribed", (await SubscribeAsync(client, Link, TestBudgets.Op)).Name);
            return client;
        }

        private sealed class Game
        {
            public bool Connected { get; set; } = true;

            public bool Destroyed { get; set; }

            /// <summary>The instant of every link-down report handed to the engine.</summary>
            public List<double> DownReports { get; } = new List<double>();
        }

        private sealed class Seated
        {
            private readonly ChannelEngine _engine;
            private readonly TestClient _client;

            public Seated(ChannelEngine engine, TestClient client, double delay)
            {
                _engine = engine;
                _client = client;
                Delay = delay;
            }

            public double Delay { get; }

            public List<(bool Connected, double ValidAt, double DeliveredAt, double ReadAtUt)> Reports { get; } =
                new List<(bool, double, double, double)>();

            public async Task ReadAsync(double ut)
            {
                foreach (var frame in await DrainAllStreamDataAsync(_engine, _client))
                {
                    if (frame.Topic == Link && frame.Payload is IDictionary<string, object?> payload)
                    {
                        Reports.Add(((bool)payload["connected"]!, frame.Meta.ValidAt, frame.Meta.DeliveredAt, ut));
                    }
                }
            }
        }

        /// <summary>
        /// The game's comms Uplink as the engine sees it: a published link report
        /// and server-side delay and link reads, both of which stop answering once
        /// the craft is destroyed while the report of a link that was down goes on.
        /// </summary>
        private sealed class CommsLikeUplink : ISitrepUplink
        {
            public const double KeyframeSeconds = 30.0;

            private readonly Game _game;

            public CommsLikeUplink(Game game) => _game = game;

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "comms-like-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    { Kind = SampleKind.Continuous,
                        Topic = Link,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: KeyframeSeconds, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                var link = host.Publisher(Link);
                host.AddSampledSource(
                    snapshot => Tuple.Create(snapshot!.Ut, _game.Connected),
                    captured =>
                    {
                        var (ut, connected) = (Tuple<double, bool>)captured!;
                        if (!connected)
                        {
                            _game.DownReports.Add(ut);
                        }
                        link.Publish(new CommsLink { Connected = connected }, ut);
                    });
                host.SetSignalDelaySource(_ => _game.Destroyed
                    ? null
                    : new CommsDelay
                    {
                        OneWaySeconds = _game.Connected ? HomeDelay : (double?)null,
                        Source = CommsDelaySource.SignalDelay,
                    });
                host.SetConnectivitySource(_ => _game.Destroyed ? (bool?)null : _game.Connected);
            }
        }

        private sealed class SeatSource : ICommandCentreSource
        {
            private readonly ICommandCentre _centre;

            public SeatSource(string id) => _centre = new Seat(id);

            public string ProviderId => "seat-test";

            public IEnumerable<ICommandCentre> Enumerate()
            {
                yield return _centre;
            }

            private sealed class Seat : ICommandCentre
            {
                public Seat(string id) => Id = id;

                public string Id { get; }
                public string DisplayName => Id;
                public CommandCentreKind Kind => CommandCentreKind.GroundStation;
                public int? BodyIndex => null;
                public double? Latitude => null;
                public double? Longitude => null;
                public bool IsActiveNow() => true;
            }
        }
    }
}
