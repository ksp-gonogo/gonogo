using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft out of contact keeps everything it holds when the operator
    /// switches to another one: its own recording, the replies waiting aboard
    /// and what it carries for other craft all arrive once it is heard again.
    /// Only the copies held as the active craft's readings go, so no screen is
    /// ever shown one craft's recording as another's.
    /// </summary>
    public class SwitchAwayFromADarkCraftTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string A = ScriptedContactGame.ActiveGuid;
        private const string B = ScriptedContactGame.RelayGuid;

        /// <summary>A topic that follows the active craft, as every reading of a craft on a screen does.</summary>
        internal const string Following = "switch.flight";

        /// <summary>A topic of whichever craft is active, with no lane for each craft.</summary>
        private const string ActiveOnly = ScriptedContactUplink.ActiveTelemetryTopic;

        /// <summary>Added to craft B's readings, so a reading says whose it is.</summary>
        private const double OfB = 1e6;

        private static double ReadingOf(string craft, double ut) => craft == A ? ut : OfB + ut;

        private static ContactPlan Plan(params (string From, string To, ContactWindow[] Windows)[] pairs) => Plan(1.0, pairs);

        private static ContactPlan Plan(double lightSeconds, params (string From, string To, ContactWindow[] Windows)[] pairs)
        {
            const double horizon = 100_000.0;
            var meters = lightSeconds / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
            return new ContactPlan(
                0.0, horizon, 1000.0,
                pairs.Select(p => new PairPlan(p.From, p.To, horizon, p.Windows, 0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray())).ToList(),
                0, 0);
        }

        private static ContactWindow[] LostBetween(double lost, double back) => new[] { new ContactWindow(null, lost), new ContactWindow(back, null) };

        private static readonly ContactWindow[] Never = { new ContactWindow(90_000, null) };

        /// <summary>Which craft is flown at each instant, and which links there are.</summary>
        private sealed class Flight
        {
            public Func<double, string> Flown { get; set; } = _ => A;

            public Func<double, bool> AHearsHome { get; set; } = _ => true;

            public Func<double, bool> BHearsHome { get; set; } = _ => true;

            public Func<double, bool> CraftHearEachOther { get; set; } = _ => false;

            public double Step { get; set; } = 1.0;

            /// <summary>The light time between either craft and home, in seconds.</summary>
            public double LightSeconds { get; set; } = 1.0;

            public ContactPlan Plan { get; set; } = null!;
        }

        private sealed class Rig : IAsyncDisposable
        {
            private readonly Flight _flight;
            private double _ut;

            private Rig(ReckonedVantageWorld world, Flight flight)
            {
                World = world;
                _flight = flight;
            }

            public ReckonedVantageWorld World { get; }

            public ChannelEngine Engine => World.Engine;

            private TestClient Screen { get; set; } = null!;

            /// <summary>Every reading of the following topic the screen at home was sent, in order: the reading, the instant it describes, and the game time it arrived.</summary>
            public List<(double Value, double ValidAt, double DeliveredAt)> Shown { get; } = new List<(double, double, double)>();

            /// <summary>The instants of craft A shown at home.</summary>
            public double[] OfCraftA => Shown.Where(f => f.Value < OfB).Select(f => f.ValidAt).Distinct().OrderBy(v => v).ToArray();

            public double[] OfCraftB => Shown.Where(f => f.Value >= OfB).Select(f => f.ValidAt).Distinct().OrderBy(v => v).ToArray();

            public static async Task<Rig> StartAsync(Flight flight)
            {
                var game = new ScriptedContactGame { ActiveSeconds = flight.LightSeconds, FarLinkedToRelay = false, ReportsActiveLink = false };
                SetLinks(game, flight, 0.0);
                var world = await ReckonedVantageWorld.StartAsync(
                    game, watchTelemetry: true, beforeStart: engine => engine.RegisterUplink(new FlightUplink()));
                world.Engine.SetCentrePlans(_ => flight.Plan, () => 1);
                return new Rig(world, flight) { Screen = (await world.SitDownAtAsync(Home, Following)).Client };
            }

            private static void SetLinks(ScriptedContactGame game, Flight flight, double ut)
            {
                game.ActiveNow = flight.Flown(ut);
                game.ActiveConnected = game.ActiveNow == A ? flight.AHearsHome(ut) : flight.BHearsHome(ut);
                game.ActiveLinkedToHomeSeconds = flight.AHearsHome(ut) ? flight.LightSeconds : (double?)null;
                game.ActiveLinkedToRelaySeconds = flight.CraftHearEachOther(ut) ? 1.0 : (double?)null;
                game.RelayFromHomeSeconds = flight.LightSeconds;
                game.RelayConnected = flight.BHearsHome(ut);
                game.CraftSeconds[A] = Delays(flight.AHearsHome(ut), flight.LightSeconds);
                game.CraftSeconds[B] = Delays(flight.BHearsHome(ut), flight.LightSeconds);
            }

            private static Dictionary<string, double> Delays(bool heard, double seconds) => heard
                ? new Dictionary<string, double> { [Home] = seconds, [ScriptedContactGame.Far] = seconds }
                : new Dictionary<string, double>();

            public async Task RunToAsync(double end)
            {
                while (_ut + _flight.Step <= end + 1e-9)
                {
                    _ut += _flight.Step;
                    SetLinks(World.Game, _flight, _ut);
                    World.Game.ActiveValue = ReadingOf(World.Game.ActiveNow, _ut);
                    var other = World.Game.ActiveNow == A ? B : A;
                    Engine.WriteCraftSnapshot(other, new KspSnapshot
                    {
                        Ut = _ut,
                        Values = new Dictionary<string, object?>
                        {
                            ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = other } },
                        },
                    });
                    World.Tick(_ut);
                }
                await DrainAsync();
            }

            private async Task DrainAsync()
            {
                await World.SettleAsync();
                while (true)
                {
                    string raw;
                    try
                    {
                        raw = await Screen.ReceiveAsync(TestBudgets.Quiet);
                    }
                    catch (OperationCanceledException)
                    {
                        return;
                    }
                    using var doc = JsonDocument.Parse(raw);
                    var frame = doc.RootElement;
                    if (frame.GetProperty("type").GetString() != "stream-data"
                        || frame.GetProperty("topic").GetString() != Following
                        || frame.GetProperty("payload").ValueKind != JsonValueKind.Number)
                    {
                        continue;
                    }
                    var meta = frame.GetProperty("meta");
                    Shown.Add((frame.GetProperty("payload").GetDouble(), meta.GetProperty("validAt").GetDouble(), meta.GetProperty("deliveredAt").GetDouble()));
                }
            }

            public async ValueTask DisposeAsync()
            {
                await Screen.DisposeAsync();
                await World.DisposeAsync();
            }
        }

        private static string Holes(double[] instants, double step) => string.Join(
            "; ", Enumerable.Range(1, Math.Max(0, instants.Length - 1)).Where(i => instants[i] - instants[i - 1] > step + 1e-6).Select(i => instants[i - 1] + " to " + instants[i]));

        /// <summary>
        /// The chart of a craft that lost contact has no hole in it, whenever the
        /// operator was away on another craft: before, during or after the loss,
        /// and however long.
        /// </summary>
        [Theory]
        [InlineData(200, 500, 100, 300, 2)]
        [InlineData(400, 500, 100, 300, 2)]
        [InlineData(60, 500, 100, 300, 2)]
        [InlineData(150, 250, 100, 300, 2)]
        [InlineData(200, 1000, 100, 700, 2)]
        [InlineData(200, 500, 100, 300, 0.25)]
        public async Task ACraftLeftWhileOutOfContactShowsItsWholeRecordingOnTheReturn(double away, double returned, double lost, double back, double step)
        {
            await using var rig = await Rig.StartAsync(new Flight
            {
                Flown = ut => ut >= away && ut < returned ? B : A,
                AHearsHome = ut => ut < lost || ut >= back,
                Step = step,
                Plan = Plan((ScriptedContactGame.Active, Home, LostBetween(lost, back)), (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) })),
            });

            var end = Math.Max(returned, back) + 100;
            await rig.RunToAsync(end);

            var shown = rig.OfCraftA;
            Assert.Equal("", Holes(shown, step));
            Assert.Equal(0.0, shown[0]);
            Assert.True(shown[^1] >= end - 2, "the last reading shown is from " + shown[^1]);
        }

        /// <summary>
        /// Craft A carries home's command to craft B, and B's reply back. At the
        /// switch away from A the reply waits aboard it, or the command itself
        /// does. Either way the command runs once and its reply reaches the centre
        /// when A is heard again.
        /// </summary>
        [Theory]
        [InlineData(60, 150, true)]
        [InlineData(250, 280, false)]
        public async Task ACommandAndItsReplyStillArriveWhenTheCraftCarryingThemIsSwitchedAwayFrom(double met, double parted, bool ranBeforeTheSwitch)
        {
            await using var rig = await Rig.StartAsync(new Flight
            {
                Flown = ut => ut >= 200 ? B : A,
                AHearsHome = ut => ut < 50 || ut >= 300,
                BHearsHome = _ => false,
                CraftHearEachOther = ut => ut >= met && ut < parted,
                Plan = Plan(
                    (ScriptedContactGame.Active, Home, LostBetween(50, 300)),
                    (ScriptedContactGame.Relay, ScriptedContactGame.Active, new[] { new ContactWindow(met, parted) }),
                    (ScriptedContactGame.Relay, Home, Never)),
            });
            await rig.RunToAsync(40);

            object? reply = null;
            rig.Engine.DispatchCommandAndWait(ScriptedContactUplink.RelayCommand, "x", Home, r => reply = r, TestBudgets.Op);
            await rig.RunToAsync(199);
            Assert.Equal(
                ranBeforeTheSwitch ? typeof(ReportMessage) : typeof(CommandMessage),
                rig.Engine.DeliverySnapshotNow().Held.Where(held => held.Node == ScriptedContactGame.Active && held.Away == null).Select(held => held.Message.GetType()).Distinct().SingleOrDefault());
            await rig.RunToAsync(299);
            Assert.Null(reply);

            await rig.RunToAsync(310);
            Assert.NotNull(reply);
        }

        /// <summary>
        /// Craft B handed its recording to craft A, which held it for its own next
        /// contact. Switching away from A leaves that aboard, and it reaches home
        /// when A does.
        /// </summary>
        [Fact]
        public async Task AReadingCarriedForAnotherCraftStillArrivesWhenTheOneCarryingItIsSwitchedAwayFrom()
        {
            await using var rig = await Rig.StartAsync(new Flight
            {
                Flown = ut => ut >= 200 ? B : A,
                AHearsHome = ut => ut < 50 || ut >= 300,
                BHearsHome = ut => ut < 50,
                CraftHearEachOther = ut => ut >= 60 && ut < 150,
                Plan = Plan(
                    (ScriptedContactGame.Active, Home, LostBetween(50, 300)),
                    (ScriptedContactGame.Relay, ScriptedContactGame.Active, new[] { new ContactWindow(60, 150) }),
                    (ScriptedContactGame.Relay, Home, Never)),
            });

            await rig.RunToAsync(199);
            Assert.Contains(rig.Engine.HeldSpansForTests, span => span.Craft == ScriptedContactGame.Relay && span.Topic.EndsWith(Following, StringComparison.Ordinal));
            await rig.RunToAsync(320);

            // What B handed over in the window's last seconds may still have been aboard it when the window closed.
            Assert.Equal(
                Enumerable.Range(50, 90).Select(v => (double)v),
                rig.OfCraftB.Where(ut => ut >= 50 && ut < 140));
        }

        /// <summary>From one craft out of contact to another and back, before either is heard again: each one's recording is whole once it is.</summary>
        [Fact]
        public async Task TwoCraftOutOfContactEachKeepTheirRecordingThroughSwitchesBetweenThem()
        {
            await using var rig = await Rig.StartAsync(new Flight
            {
                Flown = ut => (ut >= 150 && ut < 200) || ut >= 400 ? B : A,
                AHearsHome = ut => ut < 100 || ut >= 300,
                BHearsHome = ut => ut < 100 || ut >= 350,
                Plan = Plan(
                    (ScriptedContactGame.Active, Home, LostBetween(100, 300)),
                    (ScriptedContactGame.Relay, Home, LostBetween(100, 350))),
            });

            await rig.RunToAsync(500);

            var ofA = rig.OfCraftA;
            Assert.Equal("", Holes(ofA, 1.0));
            Assert.Equal(0.0, ofA[0]);
            Assert.True(ofA[^1] >= 398, "the last reading of the first craft is from " + ofA[^1]);
            // Its lane was first heard of when it was first watched, so what it shows starts somewhere before the loss.
            var ofB = rig.OfCraftB;
            Assert.Equal("", Holes(ofB, 1.0));
            Assert.True(ofB[0] <= 100 && ofB[^1] >= 498, "the second craft shows " + ofB[0] + " to " + ofB[^1]);
        }

        /// <summary>
        /// A topic of whichever craft is active shows only the craft that is. What
        /// the craft left behind recorded for it is not shown as the new craft's,
        /// whether it is still aboard, waiting at a relay or already on its way
        /// home at the switch.
        /// </summary>
        [Theory]
        [InlineData("aboard")]
        [InlineData("at a relay")]
        [InlineData("on its way")]
        public async Task NothingTheCraftLeftBehindRecordedIsShownAsTheNewCrafts(string where)
        {
            var switched = where == "on its way" ? 302.0 : 200.0;
            await using var rig = await Rig.StartAsync(new Flight
            {
                Flown = ut => ut >= switched ? B : A,
                AHearsHome = ut => ut < 50 || (where != "at a relay" && ut >= 300),
                BHearsHome = ut => where != "at a relay" || ut >= 250,
                CraftHearEachOther = ut => where == "at a relay" && ut >= 60 && ut < 150,
                LightSeconds = where == "on its way" ? 5.0 : 1.0,
                Plan = where == "at a relay"
                    ? Plan(
                        (ScriptedContactGame.Active, ScriptedContactGame.Relay, new[] { new ContactWindow(60, 150) }),
                        (ScriptedContactGame.Active, Home, Never),
                        (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(250, null) }))
                    : Plan(
                        where == "on its way" ? 5.0 : 1.0,
                        (ScriptedContactGame.Active, Home, LostBetween(50, 300)),
                        (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) })),
            });

            await rig.RunToAsync(switched - 1);
            Assert.Contains(rig.Engine.HeldSpansForTests, span => span.Craft == ScriptedContactGame.Active && span.Topic == ActiveOnly);
            await rig.RunToAsync(400);

            var late = rig.World.Home.Telemetry.Where(f => f.DeliveredAt >= switched && f.Value >= 50 && f.Value < 298).Select(f => f.Value + " at " + f.DeliveredAt).ToList();
            Assert.Equal(new List<string>(), late);
            Assert.Contains(rig.World.Home.Telemetry, f => f.Value >= OfB + switched);

            // Nor is it kept: once both craft have been heard, nothing of the topic is held for either.
            Assert.Equal(rig.Engine.ReallyHeldBytesForTests, rig.Engine.RecordedBytes);
            Assert.DoesNotContain(rig.Engine.HeldSpansForTests, span => span.Craft == ScriptedContactGame.Active && span.Topic == ActiveOnly);
        }

        /// <summary>Twenty minutes out of contact with ten switches holds the whole recording once, and no more than the same loss with none.</summary>
        [Fact]
        public async Task SwitchingBackAndForthOverALongLossHoldsTheRecordingOnce()
        {
            async Task<(long Held, long Really, double[] Aboard)> Lose(Func<double, string> flown)
            {
                await using var rig = await Rig.StartAsync(new Flight
                {
                    Flown = flown,
                    AHearsHome = ut => ut < 100,
                    Plan = Plan((ScriptedContactGame.Active, Home, LostBetween(100, 90_000)), (ScriptedContactGame.Relay, Home, new[] { new ContactWindow(null, null) })),
                });
                await rig.RunToAsync(1300);
                var aboard = rig.Engine.HeldSpansForTests
                    .Where(span => span.Craft == ScriptedContactGame.Active && span.Centre == Home && span.Topic != Following && span.Topic.EndsWith(Following, StringComparison.Ordinal))
                    .SelectMany(span => span.Samples)
                    .Select(sample => sample.Ut)
                    .OrderBy(ut => ut)
                    .ToArray();
                return (rig.Engine.RecordedBytes, rig.Engine.ReallyHeldBytesForTests, aboard);
            }

            var stayed = await Lose(_ => A);
            var switched = await Lose(ut => ut >= 150 && ut < 1250 && (int)((ut - 150) / 110) % 2 == 0 ? B : A);

            Assert.Equal(switched.Really, switched.Held);
            Assert.True(switched.Held <= stayed.Held, switched.Held + " bytes held with the switches, " + stayed.Held + " without");
            Assert.Equal(stayed.Aboard, switched.Aboard);
            Assert.InRange(switched.Aboard.Length, 1185, 1201);
        }

        /// <summary>The following topic, which says which craft it was read from.</summary>
        internal sealed class FlightUplink : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "switch-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Continuous,
                        Topic = Following,
                        Delivery = Delivery.LossyLatest,
                        Recordable = true,
                        Delay = DelayRole.Delayed,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(Following, Read);
                ((ICraftLaneHost)host).FollowActiveCraft(Following);
            }

            private static object? Read(KspSnapshot? snapshot) =>
                snapshot != null
                && snapshot.Values.TryGetValue("vessel", out var vessel)
                && vessel is Dictionary<string, object?> read
                && read["identity"] is Dictionary<string, object?> identity
                    ? ReadingOf((string)identity["id"]!, snapshot.Ut)
                    : (object?)null;
        }
    }
}
