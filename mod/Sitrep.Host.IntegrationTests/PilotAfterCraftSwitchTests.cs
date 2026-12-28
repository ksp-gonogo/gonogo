using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Xunit;
using Xunit.Abstractions;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The pilot's seat follows the active craft, so a switch puts the pilot
    /// aboard a craft whose unchanged readings were taken before anyone sat there.
    /// The pilot is owed them as soon as KSC is.
    /// </summary>
    public class PilotAfterCraftSwitchTests
    {
        private const string A = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string B = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Home = ScriptedContactGame.Home;
        private const double SwitchAt = 1020;
        private static readonly TimeSpan Brief = TimeSpan.FromMilliseconds(200);
        private static readonly string[] Topics = { "swap.crew", "swap.resources", "swap.parts" };
        private readonly ITestOutputHelper _out;

        public PilotAfterCraftSwitchTests(ITestOutputHelper output) => _out = output;

        [Theory]
        [InlineData(0.01, true, false, true)]
        [InlineData(5.0, true, false, true)]
        [InlineData(0.01, false, false, true)]
        [InlineData(0.01, true, true, true)]
        [InlineData(0.01, true, false, false)]
        [InlineData(5.0, true, false, false)]
        [InlineData(0.01, false, false, false)]
        [InlineData(0.01, true, true, false)]
        public async Task ThePilotIsSentTheNewCraftsUnchangedReadingsWithinOneDelay(double delay, bool streamedBefore, bool joinsAfter, bool craftIsACentre)
        {
            var world = new World(delay, streamedBefore, craftIsACentre);
            using var engine = world.Engine;
            try
            {
                await using var ksc = await world.Join(Home);
                var pilot = joinsAfter ? null : await world.Join(ChannelEngine.ActiveCraftVantage);
                for (var ut = 1000.0; ut < SwitchAt; ut += 1)
                {
                    world.Tick(ut);
                }
                await DrainAllStreamDataAsync(ksc, Brief);
                if (pilot != null)
                {
                    await DrainAllStreamDataAsync(pilot, Brief);
                }

                world.Active = B;
                var kscHas = new Dictionary<string, double>();
                var pilotHas = new Dictionary<string, double>();
                for (var ut = SwitchAt; ut <= SwitchAt + 40; ut += 1)
                {
                    world.Tick(ut);
                    if (pilot == null)
                    {
                        pilot = await world.Join(ChannelEngine.ActiveCraftVantage);
                    }
                    await Note(ksc, ut, kscHas);
                    await Note(pilot, ut, pilotHas);
                    if (kscHas.Count == 3 && pilotHas.Count == 3)
                    {
                        break;
                    }
                }
                var say = "delay " + delay + ", streamed before " + streamedBefore + ", joins after " + joinsAfter
                    + ", craft is a centre " + craftIsACentre + " | KSC " + Said(kscHas) + " | pilot " + Said(pilotHas);
                _out.WriteLine("SW " + say);
                await pilot!.DisposeAsync();
                Assert.True(pilotHas.Count == 3 && pilotHas.Values.All(ut => ut <= SwitchAt + delay + 2), say);
            }
            finally
            {
                engine.Stop();
            }
        }

        [Theory]
        [InlineData(0.01)]
        [InlineData(5.0)]
        public async Task TheGroundHearsNothingOfTheNewCraftBeforeItsDelay(double delay)
        {
            var world = new World(delay, streamedBefore: true, craftIsACentre: true);
            using var engine = world.Engine;
            try
            {
                await using var ksc = await world.Join(Home);
                var frames = new List<StreamData<object?>>();
                for (var ut = 1000.0; ut <= SwitchAt + 40; ut += 1)
                {
                    world.Active = ut < SwitchAt ? A : B;
                    world.Tick(ut);
                    frames.AddRange(await DrainAllStreamDataAsync(ksc, Brief));
                }
                Assert.Contains(frames, f => f.Payload?.ToString()?.EndsWith(B, StringComparison.Ordinal) == true);
                Assert.All(frames, f => Assert.True(f.Meta.DeliveredAt - f.Meta.ValidAt >= delay - 1e-6, f.Topic + " taken at " + f.Meta.ValidAt + " reached KSC at " + f.Meta.DeliveredAt));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>No delay to a craft is for its own crew. The crew of another have no route to it here.</summary>
        [Fact]
        public async Task ACraftOutOfContactIsNotMadeKnownToAnotherCraftsSeat()
        {
            var world = new World(0.01, streamedBefore: true, craftIsACentre: true);
            using var engine = world.Engine;
            try
            {
                await using var pilot = await world.Join(ChannelEngine.ActiveCraftVantage);
                foreach (var topic in Topics)
                {
                    await pilot.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = ChannelEngine.LaneTopic(B, topic) }));
                }
                var frames = new List<StreamData<object?>>();
                for (var ut = 1000.0; ut <= 1070; ut += 1)
                {
                    if (ut == 1010)
                    {
                        engine.SetVesselConnectivity(B, false);
                    }
                    world.Tick(ut);
                    frames.AddRange(await DrainAllStreamDataAsync(pilot, Brief));
                }
                Assert.Contains(frames, f => f.Payload?.ToString()?.EndsWith(A, StringComparison.Ordinal) == true);
                Assert.DoesNotContain(frames, f => f.Payload?.ToString()?.EndsWith(B, StringComparison.Ordinal) == true);
            }
            finally
            {
                engine.Stop();
            }
        }

        private static string Said(Dictionary<string, double> has) =>
            has.Count == 0 ? "nothing in 40 s" : string.Join(", ", has.OrderBy(h => h.Key).Select(h => h.Key + " +" + (h.Value - SwitchAt)));

        private static async Task Note(TestClient screen, double ut, Dictionary<string, double> has)
        {
            foreach (var frame in await DrainAllStreamDataAsync(screen, Brief))
            {
                if (frame.Payload?.ToString()?.EndsWith(B, StringComparison.Ordinal) == true && !has.ContainsKey(frame.Topic))
                {
                    has[frame.Topic] = ut;
                }
            }
        }

        private sealed class World
        {
            private readonly double _delay;
            private readonly bool _streamedBefore;

            public World(double delay, bool streamedBefore, bool craftIsACentre)
            {
                _delay = delay;
                _streamedBefore = streamedBefore;
                Engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
                Engine.RegisterCommandCentreSource(new Ground());
                /* The game gives the active craft a seat, and lists it as a command centre too while crew are aboard. */
                Engine.RegisterCommandCentreSeatSource(new ActiveSeat(this));
                if (craftIsACentre)
                {
                    Engine.RegisterCommandCentreSource(new ActiveSeat(this));
                }
                Engine.RegisterUplink(new Crafts(this));
                Engine.Start();
            }

            public ChannelEngine Engine { get; }

            public string Active { get; set; } = A;

            public async Task<TestClient> Join(string vantage)
            {
                var client = await TestClient.ConnectAsync(Engine.BoundPort, TestBudgets.Op);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = vantage }));
                foreach (var topic in Topics)
                {
                    await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                }
                return client;
            }

            public void Tick(double ut)
            {
                var other = Active == A ? B : A;
                TickAndWaitForOutboxes(Engine, ut, Of(ut, Active), TestBudgets.Op);
                if (_streamedBefore || ut >= SwitchAt)
                {
                    /* After the tick, as the background feed's readings follow it, so the centres are known when they are taken. */
                    Engine.SetVesselDelay(other, _delay);
                    Engine.WriteCraftSnapshot(other, Of(ut, other));
                }
            }

            private static KspSnapshot Of(double ut, string craft) => new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?> { ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = craft, ["name"] = craft } } },
            };

            private sealed class Crafts : ISitrepUplink
            {
                private readonly World _world;

                public Crafts(World world) => _world = world;

                public UplinkHealth Health() => UplinkHealth.Healthy;

                public UplinkManifest Manifest { get; } = new UplinkManifest
                {
                    Id = "pilot-switch-test",
                    Version = "1.0.0",
                    Channels = Topics.Select(topic => new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = topic,
                        Delivery = Delivery.LossyLatest,
                        Delay = DelayRole.Delayed,
                        Recordable = true,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    }).ToList(),
                };

                public void Register(IUplinkHost host)
                {
                    foreach (var topic in Topics)
                    {
                        host.AddChannelSource(topic, snapshot =>
                            snapshot != null && snapshot.Values.TryGetValue("vessel", out var v)
                            && v is Dictionary<string, object?> vessel && vessel["identity"] is Dictionary<string, object?> identity
                                ? topic + " of " + identity["id"]
                                : null);
                        ((ICraftLaneHost)host).FollowActiveCraft(topic);
                    }
                    host.AddSampledSource(
                        snapshot => (object)true,
                        _ =>
                        {
                            var seat = "vessel:" + _world.Active;
                            host.SetActiveVesselDelays(new Dictionary<string, double> { [seat] = 0.0, [Home] = _world._delay });
                            ((ICommandReachWriter)host).SetAuthorityDelays(new[] { (seat, _world.Active, 0.0), (Home, _world.Active, _world._delay) });
                        });
                }
            }

            private sealed class Ground : ICommandCentreSource
            {
                public string ProviderId => "pilot-switch-ground";

                public IEnumerable<ICommandCentre> Enumerate() => new ICommandCentre[] { new Centre(Home, CommandCentreKind.GroundStation) };
            }

            /* One seat, the active craft's, as the game's own seat source gives. */
            private sealed class ActiveSeat : ICommandCentreSource
            {
                private readonly World _world;

                public ActiveSeat(World world) => _world = world;

                public string ProviderId => "pilot-switch-seat";

                public IEnumerable<ICommandCentre> Enumerate() => new ICommandCentre[] { new Centre("vessel:" + _world.Active, CommandCentreKind.CrewedVessel) };
            }

            private sealed class Centre : ICommandCentre
            {
                public Centre(string id, CommandCentreKind kind)
                {
                    Id = id;
                    Kind = kind;
                }

                public string Id { get; }

                public string DisplayName => Id;

                public CommandCentreKind Kind { get; }

                public int? BodyIndex => null;

                public double? Latitude => null;

                public double? Longitude => null;

                public bool IsActiveNow() => true;
            }
        }
    }
}
