using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host.Comms;
using Sitrep.Propagation;
using Sitrep.Propagation.Visibility;
using Xunit;
using Xunit.Abstractions;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// How often a centre plans again for a craft coming down through the air
    /// under a parachute: on every capture of it, where a craft whose orbit is
    /// merely drifting waits out the drift interval between plans.
    /// </summary>
    public class ContactPlanAirReplanTests
    {
        private readonly ITestOutputHelper _output;

        public ContactPlanAirReplanTests(ITestOutputHelper output) => _output = output;

        [Fact]
        public async Task ACentrePlansAgainOnEveryCaptureOfACraftAcceleratingInTheAir()
        {
            var plans = await PlansOverTwentySecondsAsync(new CraftCapability(0.0, 0.0, 6.0, false, false, null, new ThrustAcceleration(0.0, 9.8, 0.0)));

            Assert.True(plans >= 15, "the centre planned " + plans + " times in 20 s of a craft falling through the air");
        }

        [Fact]
        public async Task ACentreWaitsOutTheDriftIntervalForACraftInTheAirThatIsNotAccelerating()
        {
            var plans = await PlansOverTwentySecondsAsync(new CraftCapability(0.0, 0.0, 6.0, false, false));

            Assert.True(plans <= 3, "the centre planned " + plans + " times in 20 s of a craft whose orbit only drifts");
        }

        [Theory]
        [InlineData(1.0)]
        [InlineData(1.0000000000000002)]
        [InlineData(0.9999999999999999)]
        public void ACraftFallingStraightDownCostsNoOtherCraftItsLook(double eccentricity)
        {
            var straight = new OrbitElements(600_000.0, eccentricity, 0.0, 0.0, 0.0, Math.PI, 0.0, 3.5316e12);

            var (log, warnings) = OneLookAt(new FallingGame(InTheAir(new CanopyReading[0])) { First = (straight, InTheAir(new CanopyReading[0])) });

            Assert.Contains(log, line => line.StartsWith("[BOUND] craft=vessel:" + FallingGame.CraftGuid + " ", StringComparison.Ordinal));
            Assert.DoesNotContain(warnings, line => line.Contains("could not be described"));
        }

        [Fact]
        public void ACraftWhoseBoundCannotBeDescribedCostsNoOtherCraftItsLook()
        {
            var orbit = new OrbitElements(700_000.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 3.5316e12);

            var (log, warnings) = OneLookAt(new FallingGame(InTheAir(new CanopyReading[0])) { First = (orbit, InTheAir(new Unreadable())) });

            Assert.Contains(log, line => line.StartsWith("[BOUND] craft=vessel:" + FallingGame.CraftGuid + " ", StringComparison.Ordinal));
            Assert.Contains(warnings, line => line.Contains("vessel:" + FallingGame.FirstGuid + " could not be described"));
        }

        private static CraftCapability InTheAir(IReadOnlyList<CanopyReading> canopies) =>
            new CraftCapability(0.0, 0.0, 100.0, false, false, null, new ThrustAcceleration(0.0, 9.8, 0.0), 0.0, canopies, 1.0);

        /// <summary>One look at the game through the production source, and what it logged and warned of.</summary>
        private static (List<string> Log, List<string> Warnings) OneLookAt(FallingGame game)
        {
            var log = new List<string>();
            var warnings = new List<string>();
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterCommandCentreSource(new Station());
            engine.RegisterUplink(new FallingUplink(game, engine, warnings.Add, log.Add));
            engine.Start();
            try
            {
                engine.TickAndWait(0.0, game.Snapshot(0.0), TestBudgets.Op);
                return (log, warnings);
            }
            finally
            {
                engine.Stop();
                engine.Dispose();
            }
        }

        /// <summary>A craft's parachutes as a reading that fails when it is used.</summary>
        private sealed class Unreadable : IReadOnlyList<CanopyReading>
        {
            public int Count => throw new InvalidOperationException("no canopies");

            public CanopyReading this[int index] => throw new InvalidOperationException("no canopies");

            public IEnumerator<CanopyReading> GetEnumerator() => throw new InvalidOperationException("no canopies");

            System.Collections.IEnumerator System.Collections.IEnumerable.GetEnumerator() => GetEnumerator();
        }

        /// <summary>How many plans the station's centre started from UT 11 to UT 30, once its first plans are made.</summary>
        private async Task<long> PlansOverTwentySecondsAsync(CraftCapability capability)
        {
            var game = new FallingGame(capability);
            var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var wall = 0.0;
            engine.SetReleaseClockForTests(() => wall += 0.05);
            engine.RegisterCommandCentreSource(new Station());
            var uplink = new FallingUplink(game, engine);
            engine.RegisterUplink(uplink);
            engine.Start();
            try
            {
                engine.TickAndWait(0.0, game.Snapshot(0.0), TestBudgets.Op);
                await using var client = await TestClient.ConnectAsync(engine.BoundPort, TestBudgets.Op);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = FallingGame.StationId }));
                foreach (var topic in new[] { ContactPlanSource.ContactsTopic, ContactPlanSource.RouteTopic })
                {
                    Assert.Equal("subscribed", (await SubscribeAsync(client, topic, TestBudgets.Op)).Name);
                }
                for (var ut = 1; ut <= 10; ut++)
                {
                    engine.TickAndWait(ut, game.Snapshot(ut), TestBudgets.Op);
                }
                var before = Plans(uplink.Census);
                for (var ut = 11; ut <= 30; ut++)
                {
                    engine.TickAndWait(ut, game.Snapshot(ut), TestBudgets.Op);
                }
                _output.WriteLine(uplink.Census);
                return Plans(uplink.Census) - before;
            }
            finally
            {
                engine.Stop();
                engine.Dispose();
            }
        }

        /// <summary>Every plan the census counts, by every reason a centre plans for; what made a ground differ is a detail of one reason and is not counted again.</summary>
        private static long Plans(string census) =>
            Regex.Matches(census, @"replan\.([a-zA-Z]+)=(\d+)")
                .Cast<Match>()
                .Sum(m => long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));

        /// <summary>One station on Kerbin's equator, and a craft about a kilometre from it sinking through the air at 6 m/s.</summary>
        private sealed class FallingGame : IContactGame
        {
            public const string StationId = "ground:S00";
            public const string CraftGuid = "pod";
            public const string FirstGuid = "first";
            private const double KerbinMu = 3.5316e12;
            private const double KerbinRadius = 600_000.0;
            private const double KerbinSiderealDay = 21_549.425;
            private const int Kerbin = 1;

            private static readonly IReadOnlyList<SystemBody> Bodies = new[]
            {
                new SystemBody(-1, new OrbitElements(0.0, 1.0, 0, 0, 0, 0, 0, 0.0)),
                new SystemBody(0, new OrbitElements(13_599_840_256.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.1723328e18), KerbinSiderealDay, 0.0),
            };

            private readonly CraftCapability _capability;

            public FallingGame(CraftCapability capability) => _capability = capability;

            public double Ut { get; private set; }

            /// <summary>A second craft the game lists ahead of the falling one.</summary>
            public (OrbitElements Orbit, CraftCapability Capability)? First { get; set; }

            public IReadOnlyList<string> Centres() => new[] { StationId };

            /*
             * The conic through the craft's state at the look's UT: 2000 m up at UT 0, falling at 6 m/s held
             * steady by its parachute, and turning with the ground above longitude 0.1 degrees, so each look
             * reads a new orbit as the real craft leaves the drag-free one it was last read on.
             */
            private OrbitElements Orbit()
            {
                var r = KerbinRadius + 2_000.0 - (6.0 * Ut);
                var longitude = (0.1 * Math.PI / 180.0) + (2.0 * Math.PI * Ut / KerbinSiderealDay);
                var vt = 2.0 * Math.PI * r / KerbinSiderealDay;
                var h = r * vt;
                var energy = (((vt * vt) + 36.0) / 2.0) - (KerbinMu / r);
                var sma = -KerbinMu / (2.0 * energy);
                var eCos = (h * h / (KerbinMu * r)) - 1.0;
                var eSin = -6.0 * h / KerbinMu;
                var ecc = Math.Sqrt((eCos * eCos) + (eSin * eSin));
                var nu = Math.Atan2(eSin, eCos);
                var eccentric = 2.0 * Math.Atan2(Math.Sqrt(1.0 - ecc) * Math.Sin(nu / 2.0), Math.Sqrt(1.0 + ecc) * Math.Cos(nu / 2.0));
                return new OrbitElements(sma, ecc, 0.0, 0.0, longitude - nu, eccentric - (ecc * Math.Sin(eccentric)), Ut, KerbinMu);
            }

            public ContactGameLook? Look()
            {
                var craft = ContactGameNode.OrbitingCraft("vessel:" + CraftGuid, Kerbin, Orbit(), null, "Pod");
                craft.Capability = _capability;
                var station = ContactGameNode.GroundStation(
                    StationId, Kerbin, RotatingGroundStation.FromLatitudeLongitude(0.0, 0.0, 0.0, KerbinSiderealDay, KerbinRadius, 0.0), null, StationId);
                var nodes = new List<ContactGameNode> { craft, station };
                if (First is { } first)
                {
                    var ahead = ContactGameNode.OrbitingCraft("vessel:" + FirstGuid, Kerbin, first.Orbit, null, "First");
                    ahead.Capability = first.Capability;
                    nodes.Insert(0, ahead);
                }
                return new ContactGameLook(nodes, Bodies, Kerbin, (_, index) => index == Kerbin ? KerbinRadius : 0.0)
                {
                    Roster = new List<CommandCentreEntry>
                    {
                        new CommandCentreEntry
                        {
                            Id = StationId, DisplayName = StationId, Kind = nameof(CommandCentreKind.GroundStation), BodyIndex = Kerbin, Active = true, DelayQuality = "routed",
                        },
                    },
                    Sight = new Dictionary<string, IReadOnlyDictionary<string, double>>
                    {
                        ["vessel:" + CraftGuid] = new Dictionary<string, double> { [StationId] = 1e-5 },
                    },
                    Vessels = new List<string> { CraftGuid },
                };
            }

            public KspSnapshot Snapshot(double ut)
            {
                Ut = ut;
                return new KspSnapshot
                {
                    Ut = ut,
                    Values = new Dictionary<string, object?>
                    {
                        ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = CraftGuid } },
                        ["vessels"] = new List<object?>
                        {
                            new Dictionary<string, object?>
                            {
                                ["id"] = CraftGuid, ["name"] = "Pod", ["vesselType"] = "Probe", ["situation"] = "FLYING", ["commsConnected"] = true,
                            },
                        },
                    },
                };
            }
        }

        /// <summary>The production contact plan over <see cref="FallingGame"/>, planning inline so every plan a tick starts is counted by the next.</summary>
        private sealed class FallingUplink : ISitrepUplink
        {
            private readonly ContactPlanSource _source;
            private readonly FallingGame _game;
            private readonly ChannelEngine _engine;
            private readonly DeliveryInputs _inputs = new DeliveryInputs();
            private float _wall;

            public FallingUplink(FallingGame game, ChannelEngine engine, Action<string>? warn = null, Action<string>? log = null)
            {
                _game = game;
                _engine = engine;
                _source = new ContactPlanSource(game, () => _wall += 1f, warn, planInline: true, log: log);
                _inputs.SetLightFactor(1.0);
                engine.SetDeliveryInputs(_inputs);
                Manifest = new UplinkManifest
                {
                    Id = "air-replan-test",
                    Version = "1.0.0",
                    Channels = ContactPlanSource.Channels(),
                    Commands = ContactPlanSource.Commands(),
                };
            }

            public UplinkManifest Manifest { get; }

            public string Census => _source.CensusDescribe();

            public UplinkHealth Health() => _source.Health();

            public void Register(IUplinkHost host)
            {
                host.AddSampledSource(_ => _game, _ => WriteLedger());
                _source.Register(host);
            }

            private void WriteLedger()
            {
                _engine.SetVesselDelay(FallingGame.CraftGuid, 1e-5);
                _engine.SetVesselConnectivity(FallingGame.CraftGuid, true);
                _engine.SetAuthorityDelays(new[] { (FallingGame.StationId, FallingGame.CraftGuid, 1e-5) });
                _engine.SetActiveVesselDelays(new Dictionary<string, double> { [FallingGame.StationId] = 1e-5 });
                _inputs.SetLinks(new LiveLinkGraph(new[] { (FallingGame.StationId, "vessel:" + FallingGame.CraftGuid, 1e-5) }));
            }
        }

        private sealed class Station : ICommandCentreSource
        {
            public string ProviderId => "air-replan-test";

            public IEnumerable<ICommandCentre> Enumerate() => new ICommandCentre[] { new Ground() };

            private sealed class Ground : ICommandCentre
            {
                public string Id => FallingGame.StationId;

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
