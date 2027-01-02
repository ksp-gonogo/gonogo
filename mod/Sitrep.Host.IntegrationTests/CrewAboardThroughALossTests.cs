using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Core;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The crew aboard a craft read it live through a loss of contact, so what the craft
    /// records for the ground is not sent to them as well. Every other centre still gets
    /// the whole recording, and a page at the seat still gets whatever it did not read live.
    /// </summary>
    public class CrewAboardThroughALossTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string A = ScriptedContactGame.ActiveGuid;
        private const string B = ScriptedContactGame.RelayGuid;
        private const string Seat = ScriptedContactGame.Active;
        private const string OtherSeat = ScriptedContactGame.Relay;
        private const string Pilot = ChannelEngine.ActiveCraftVantage;

        /// <summary>A topic with a new reading every second, as an altitude has.</summary>
        private const string EachSecond = "aboard.each";

        /// <summary>A topic sent when it changes, every 25 s here, and every 30 s besides, as the crew list is.</summary>
        private const string OnChange = "aboard.still";

        /// <summary>A topic with a new reading every second that no craft lane keeps, as an Uplink's own has.</summary>
        private const string NoLane = "aboard.nolane";

        /// <summary>Added to craft B's readings, so a reading says whose it is.</summary>
        private const double OfB = 1e6;

        private const double Lost = 100;
        private const double Back = 200;

        private readonly record struct Frame(string Topic, double Value, double ValidAt, double DeliveredAt, Staleness Staleness, double? GapSinceUt, long? SampleId);

        private sealed class Screen
        {
            public Screen(TestClient client) => Client = client;

            public TestClient Client { get; }

            public List<Frame> Frames { get; } = new List<Frame>();
            public List<string> Links { get; } = new List<string>();

            /// <summary>The "no reading" each topic was sent when its craft was left, with a value of zero.</summary>
            public List<Frame> Withdrawn { get; } = new List<Frame>();

            /// <summary>The instants of craft A this screen has been shown on <paramref name="topic"/>, in order.</summary>
            public double[] InstantsOfA(string topic) =>
                Frames.Where(f => f.Topic == topic && f.Value < OfB).Select(f => f.ValidAt).Distinct().OrderBy(ut => ut).ToArray();
        }

        /// <summary>
        /// Craft A out of contact from <see cref="Lost"/> to <see cref="Back"/>, with its recording
        /// carried by the network as the plan has it, or held aboard until contact returns.
        /// </summary>
        private sealed class Rig : IAsyncDisposable
        {
            private readonly double _delay;
            private readonly ReckonedVantageWorld? _world;
            private readonly List<Screen> _screens = new List<Screen>();
            private string? _saved;
            private double _ut;

            private Rig(ChannelEngine engine, ReckonedVantageWorld? world, double delay)
            {
                Engine = engine;
                _world = world;
                _delay = delay;
            }

            public ChannelEngine Engine { get; }

            public Func<double, string> Flown { get; set; } = _ => A;

            private static bool InContact(double ut) => ut < Lost || ut >= Back;

            public static async Task<Rig> StartAsync(bool routed, double delay)
            {
                if (!routed)
                {
                    var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
                    engine.RegisterCommandCentreSource(new Centre(Home, CommandCentreKind.GroundStation));
                    engine.RegisterCommandCentreSeatSource(new Centre(Seat, CommandCentreKind.CrewedVessel));
                    engine.RegisterUplink(new BlackoutRecorderTestUplink());
                    engine.RegisterUplink(new Aboard());
                    engine.RegisterUplink(new Rows());
                    engine.Start();
                    var plain = new Rig(engine, null, delay);
                    plain.Tick();
                    return plain;
                }

                var game = new ScriptedContactGame
                {
                    FarLinkedToRelay = false, ReportsActiveLink = false, RelayIsCentre = true, RelayIsEngineCentre = true, ActiveFromRelaySeconds = 1.0,
                };
                SetLinks(game, A, 0.0, delay);
                var world = await ReckonedVantageWorld.StartAsync(
                    game, watchTelemetry: true, seatAboardActive: true, beforeStart: engine =>
                    {
                        engine.RegisterUplink(new Aboard());
                        // A craft with the crew to command others is a command centre as well as a seat.
                        engine.RegisterCommandCentreSource(new Centre(Seat, CommandCentreKind.CrewedVessel));
                    });
                var plan = Plan(delay);
                world.Engine.SetCentrePlans(_ => plan, () => 1);
                return new Rig(world.Engine, world, delay);
            }

            private static ContactPlan Plan(double delay)
            {
                const double horizon = 100_000.0;
                var meters = Math.Max(delay, 0.001) / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
                PairPlan Pair(string from, string to, params ContactWindow[] windows) =>
                    new PairPlan(from, to, horizon, windows, 0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray());
                return new ContactPlan(
                    0.0, horizon, 1000.0,
                    new List<PairPlan>
                    {
                        Pair(Seat, Home, new ContactWindow(null, Lost), new ContactWindow(Back, null)),
                        Pair(Seat, OtherSeat, new ContactWindow(null, Lost), new ContactWindow(Back, null)),
                        Pair(OtherSeat, Home, new ContactWindow(null, null)),
                    },
                    0, 0);
            }

            private static void SetLinks(ScriptedContactGame game, string flown, double ut, double delay)
            {
                var heard = InContact(ut);
                game.ActiveNow = flown;
                game.ActiveSeconds = delay;
                game.ActiveConnected = flown == B || heard;
                game.ActiveLinkedToHomeSeconds = heard ? delay : (double?)null;
                game.ActiveLinkedToRelaySeconds = heard ? 1.0 : (double?)null;
                game.RelayFromHomeSeconds = delay;
                game.RelayConnected = true;
                game.CraftSeconds[A] = heard
                    ? new Dictionary<string, double> { [Home] = delay, [ScriptedContactGame.Far] = delay, [OtherSeat] = 1.0 }
                    : new Dictionary<string, double>();
                game.CraftSeconds[A][Seat] = 0.0;
                game.CraftSeconds[B] = new Dictionary<string, double> { [Home] = delay, [ScriptedContactGame.Far] = delay, [OtherSeat] = 0.0 };
            }

            /// <summary>Opens a page at <paramref name="vantage"/>, keeping what it is sent on opening.</summary>
            public async Task<Screen> OpenAsync(string vantage)
            {
                var client = await TestClient.ConnectAsync(Engine.BoundPort, TestBudgets.Op);
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = vantage }));
                foreach (var topic in new[] { EachSecond, OnChange, NoLane })
                {
                    await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                }
                var screen = new Screen(client);
                _screens.Add(screen);
                await DrainAsync(screen);
                return screen;
            }

            /// <summary>Moves a page to <paramref name="vantage"/>, subscribing again as a client does.</summary>
            public async Task MoveAsync(Screen screen, string vantage)
            {
                await screen.Client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = vantage }));
                foreach (var topic in new[] { EachSecond, OnChange, NoLane })
                {
                    await screen.Client.SendAsync(EnvelopeCodec.WriteUnsubscribe(new Unsubscribe { Topic = topic }));
                    await screen.Client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                }
                await DrainAsync(screen);
            }

            public void Save()
            {
                var held = Engine.DeliverySnapshotNow();
                _saved = DeliverySnapshotCodec.Encode(held);
                Engine.NoteSaved(held, null, _ut, token: "own");
            }

            public async Task LoadAsync(double savedUt)
            {
                await DrainAsync();
                Engine.SetGameState(GamePhase.Loading, "FLIGHT");
                Engine.NoteLoadStarted();
                Engine.NoteGameLoaded(DeliverySnapshotCodec.Decode(_saved), savedUt: savedUt, token: "own");
                for (var i = 0; i < 3; i++)
                {
                    TickAndWaitForOutboxes(Engine, savedUt, new KspSnapshot { Ut = savedUt, Values = new Dictionary<string, object?>() }, TestBudgets.Op);
                }
                Engine.SetGameState(GamePhase.Ready, "FLIGHT");
                _ut = savedUt;
                await DrainAsync();
            }

            public async Task RunToAsync(double end)
            {
                while (_ut < end)
                {
                    _ut += 1.0;
                    Tick();
                }
                await DrainAsync();
            }

            private void Tick()
            {
                if (_world == null)
                {
                    var heard = Flown(_ut) == B || InContact(_ut);
                    TickAndWaitForOutboxes(
                        Engine, _ut, BlackoutRecorderTestUplink.Snapshot(_ut, connected: heard, delay: heard ? _delay : 0.0, activeCraft: Flown(_ut)), TestBudgets.Op);
                    return;
                }
                var flown = Flown(_ut);
                SetLinks(_world.Game, flown, _ut, _delay);
                var other = flown == A ? B : A;
                Engine.WriteCraftSnapshot(other, new KspSnapshot
                {
                    Ut = _ut,
                    Values = new Dictionary<string, object?>
                    {
                        ["vessel"] = new Dictionary<string, object?> { ["identity"] = new Dictionary<string, object?> { ["id"] = other } },
                    },
                });
                _world.Tick(_ut);
            }

            private async Task DrainAsync()
            {
                if (_world != null)
                {
                    await _world.SettleAsync();
                }
                foreach (var screen in _screens)
                {
                    await DrainAsync(screen);
                }
            }

            private async Task DrainAsync(Screen screen)
            {
                foreach (var raw in await ReceiveAllSentAsync(Engine, screen.Client))
                {
                    using var doc = JsonDocument.Parse(raw);
                    var frame = doc.RootElement;
                    if (frame.GetProperty("type").GetString() == "stream-data" && frame.GetProperty("topic").GetString() == ChannelEngine.ConnectivityMetaTopic)
                    {
                        screen.Links.Add(frame.GetProperty("meta").GetProperty("validAt").GetDouble() + " " + frame.GetProperty("payload").GetRawText());
                    }
                    if (frame.GetProperty("type").GetString() != "stream-data" || frame.GetProperty("payload").ValueKind is not (JsonValueKind.Number or JsonValueKind.Null))
                    {
                        continue;
                    }
                    var meta = frame.GetProperty("meta");
                    var payload = frame.GetProperty("payload");
                    (payload.ValueKind == JsonValueKind.Null ? screen.Withdrawn : screen.Frames).Add(new Frame(
                        frame.GetProperty("topic").GetString()!,
                        payload.ValueKind == JsonValueKind.Null ? 0.0 : payload.GetDouble(),
                        meta.GetProperty("validAt").GetDouble(),
                        meta.GetProperty("deliveredAt").GetDouble(),
                        (Staleness)meta.GetProperty("staleness").GetInt32(),
                        meta.TryGetProperty("gapSinceUt", out var gap) && gap.ValueKind == JsonValueKind.Number ? gap.GetDouble() : (double?)null,
                        meta.TryGetProperty("sampleId", out var id) && id.ValueKind == JsonValueKind.Number ? id.GetInt64() : (long?)null));
                }
            }

            public async ValueTask DisposeAsync()
            {
                foreach (var screen in _screens)
                {
                    await screen.Client.DisposeAsync();
                }
                if (_world != null)
                {
                    await _world.DisposeAsync();
                    return;
                }
                Engine.Stop();
                Engine.Dispose();
            }
        }

        private static IEnumerable<double> Seconds(double from, double to) => Enumerable.Range((int)from, (int)(to - from)).Select(ut => (double)ut);

        private static void ReadLiveThroughout(string who, IEnumerable<Frame> frames, double from, double to)
        {
            var seen = frames.ToList();
            var recorded = seen.Where(f => f.Staleness == Staleness.Recorded).ToList();
            Assert.True(recorded.Count == 0, who + " was sent " + recorded.Count + " recorded readings, the first " + recorded.FirstOrDefault());
            var each = seen.Where(f => f.Topic == EachSecond).ToList();
            Assert.Equal(Seconds(from, to), each.Select(f => f.ValidAt).Where(ut => ut >= from && ut < to).Distinct());
            Assert.All(each, f => Assert.Equal(f.ValidAt, f.DeliveredAt, 3));
            Assert.Contains(seen, f => f.Topic == OnChange);
        }

        /// <summary>No reading comes as a recording to a screen that already has it.</summary>
        private static void NothingSentAgain(string who, Screen screen)
        {
            var had = new HashSet<(string, long)>();
            foreach (var f in screen.Frames)
            {
                Assert.NotNull(f.SampleId);
                Assert.True(had.Add((f.Topic, f.SampleId!.Value)) || f.Staleness != Staleness.Recorded, who + " was sent again " + f);
            }
        }

        private static void HasTheWholeRecording(string who, Screen screen)
        {
            foreach (var topic in new[] { EachSecond, OnChange })
            {
                var dark = screen.Frames.Where(f => f.Topic == topic && f.ValidAt >= Lost && f.ValidAt < Back).ToList();
                Assert.All(dark, f =>
                {
                    Assert.Equal(Staleness.Recorded, f.Staleness);
                    Assert.True(f.DeliveredAt >= Back, who + " was sent " + f + " before contact");
                    Assert.Null(f.GapSinceUt);
                });
                Assert.Equal(dark.Select(f => f.ValidAt).OrderBy(ut => ut), dark.Select(f => f.ValidAt));
                if (topic == EachSecond)
                {
                    Assert.Equal(Seconds(Lost, Back), dark.Select(f => f.ValidAt));
                }
                else
                {
                    Assert.Equal(new[] { 4.0, 5.0, 6.0, 7.0 }, dark.Select(f => f.Value).Distinct());
                }
            }
        }

        [Theory]
        [InlineData(true, 0)]
        [InlineData(true, 5)]
        [InlineData(false, 0)]
        [InlineData(false, 5)]
        public async Task TheCrewReadTheirCraftLiveThroughTheLossAndTheGroundGetsTheWholeRecording(bool routed, double delay)
        {
            await using var rig = await Rig.StartAsync(routed, delay);
            await rig.RunToAsync(10);
            var seat = await rig.OpenAsync(Seat);
            var pilot = await rig.OpenAsync(Pilot);
            var ground = await rig.OpenAsync(Home);
            var other = routed ? await rig.OpenAsync(OtherSeat) : null;
            await rig.RunToAsync(Lost - 1);
            var atTheLoss = new[] { seat, pilot }.ToDictionary(s => s, s => s.Frames.Count);

            await rig.RunToAsync(Back - 1);
            foreach (var (who, screen) in new[] { ("the seat", seat), ("the pilot", pilot) })
            {
                ReadLiveThroughout(who, screen.Frames.Skip(atTheLoss[screen]), Lost, Back);
            }
            Assert.DoesNotContain(ground.Frames, f => f.ValidAt >= Lost);

            await rig.RunToAsync(Back + 60);
            foreach (var (who, screen) in new[] { ("the seat", seat), ("the pilot", pilot) })
            {
                ReadLiveThroughout(who, screen.Frames.Skip(atTheLoss[screen]), Lost, Back + 60);
            }
            HasTheWholeRecording("the ground", ground);
            if (other != null)
            {
                HasTheWholeRecording("another craft's seat", other);
            }
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task APageOpenedAtTheSeatLateInTheLossGetsItsHistoryAndNoneOfItTwice(bool routed)
        {
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            await rig.OpenAsync(Home);
            await rig.OpenAsync(Seat);
            await rig.RunToAsync(185);
            var late = await rig.OpenAsync(Seat);
            var latePilot = await rig.OpenAsync(Pilot);
            await rig.RunToAsync(Back + 40);

            foreach (var (who, screen) in new[] { ("the late seat", late), ("the late pilot", latePilot) })
            {
                NothingSentAgain(who, screen);
                Assert.Contains(screen.Frames, f => f.Topic == OnChange && f.ValidAt <= 185);
                Assert.Equal(Seconds(185, Back + 40), screen.InstantsOfA(EachSecond).Where(ut => ut >= 185 && ut < Back + 40));
                Assert.DoesNotContain(screen.Frames, f => f.ValidAt > 185 && f.Staleness == Staleness.Recorded);
                if (!routed)
                {
                    Assert.Equal(Seconds(Lost, 185), screen.InstantsOfA(EachSecond).Where(ut => ut >= Lost && ut < 185).OrderBy(ut => ut));
                }
            }
        }

        /// <summary>
        /// The crew read their craft where they sit, so a page they open while the craft is out
        /// of contact starts on a current reading. A page opened on the ground then starts on
        /// the last reading that got out, and says so.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task APageOpenedAtTheSeatInTheLossStartsOnACurrentReadingAndOneOnTheGroundDoesNot(bool routed)
        {
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            await rig.OpenAsync(Home);
            await rig.RunToAsync(185);
            var seat = await rig.OpenAsync(Seat);
            var pilot = await rig.OpenAsync(Pilot);
            var ground = await rig.OpenAsync(Home);

            foreach (var (who, screen) in new[] { ("the seat", seat), ("the pilot", pilot) })
            {
                Assert.Contains(screen.Frames, f => f.Topic == OnChange);
                Assert.Contains(screen.Frames, f => f.Topic == EachSecond);
                var marked = screen.Frames.Where(f => f.Staleness == Staleness.Held || f.Staleness == Staleness.LastBeforeBlackout).ToList();
                Assert.True(marked.Count == 0, who + " was told its own craft is out of contact: " + marked.FirstOrDefault());
            }
            foreach (var topic in new[] { EachSecond, OnChange })
            {
                var opening = ground.Frames.Where(f => f.Topic == topic).MaxBy(f => f.ValidAt);
                Assert.True(opening.ValidAt <= Lost, "the ground was sent " + opening + " from inside the loss");
                Assert.Equal(Staleness.LastBeforeBlackout, opening.Staleness);
            }

            await rig.RunToAsync(190);
            var again = await rig.OpenAsync(Pilot);
            await rig.RunToAsync(195);
            foreach (var (who, screen) in new[] { ("the seat", seat), ("the pilot", pilot), ("the second pilot", again) })
            {
                var marked = screen.Frames.Where(f => f.Staleness == Staleness.Held || f.Staleness == Staleness.LastBeforeBlackout).ToList();
                Assert.True(marked.Count == 0, who + " was told its own craft is out of contact: " + marked.FirstOrDefault());
            }
            // One pilot's page asking to follow the craft sends another's nothing it already has.
            var twice = pilot.Frames.GroupBy(f => (f.Topic, f.SampleId)).Where(sent => sent.Count() > 1).Select(sent => sent.First()).ToList();
            Assert.True(twice.Count == 0, "the pilot was sent again " + twice.FirstOrDefault());
        }

        /// <summary>
        /// Craft B is flown from 130 to 160. The crew of craft A are not aboard a loaded craft
        /// then, so what it recorded in that time is news to its seat.
        /// </summary>
        [Fact]
        public async Task ACraftSwitchedAwayFromInTheLossAndBackGivesItsSeatWhatItHadNotRead()
        {
            await using var rig = await Rig.StartAsync(routed: true, 5);
            rig.Flown = ut => ut >= 130 && ut < 160 ? B : A;
            await rig.RunToAsync(10);
            var seat = await rig.OpenAsync(Seat);
            var ground = await rig.OpenAsync(Home);
            await rig.RunToAsync(Back + 60);

            NothingSentAgain("the seat", seat);
            Assert.Equal(Seconds(Lost, Back + 60), seat.InstantsOfA(EachSecond).Where(ut => ut >= Lost && ut < Back + 60));
            Assert.Equal(Seconds(Lost, Back), ground.InstantsOfA(EachSecond).Where(ut => ut >= Lost && ut < Back));
        }

        [Theory]
        [InlineData(true, 170)]
        [InlineData(true, 230)]
        [InlineData(false, 170)]
        [InlineData(false, 230)]
        public async Task ASaveMadeInTheLossAndLoadedLeavesTheSeatEveryReadingOnce(bool routed, double loaded)
        {
            const double saved = 150;
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            var seat = await rig.OpenAsync(Seat);
            var ground = await rig.OpenAsync(Home);
            await rig.RunToAsync(saved);
            rig.Save();
            await rig.RunToAsync(loaded);
            await rig.LoadAsync(saved);
            var atTheLoad = seat.Frames.Count;
            var groundAtTheLoad = ground.Frames.Count;
            var late = await rig.OpenAsync(Seat);
            await rig.RunToAsync(Back + 60);

            NothingSentAgain("the seat", seat);
            // Nobody is known to be aboard on the first tick after a load, so its reading comes as a recording.
            Assert.DoesNotContain(seat.Frames.Skip(atTheLoad), f => f.Staleness == Staleness.Recorded && f.ValidAt > saved + 1);
            Assert.Equal(Seconds(saved + 1, Back + 60), seat.Frames.Skip(atTheLoad).Where(f => f.Topic == EachSecond && f.ValidAt > saved && f.ValidAt < Back + 60).Select(f => f.ValidAt).Distinct().OrderBy(ut => ut));
            NothingSentAgain("a page opened after the load", late);
            Assert.Contains(late.Frames, f => f.Topic == OnChange && f.ValidAt <= saved);
            if (!routed)
            {
                Assert.Equal(Seconds(Lost, Back + 60), late.InstantsOfA(EachSecond).Where(ut => ut >= Lost && ut < Back + 60));
            }
            Assert.Equal(
                Seconds(Lost, Back),
                ground.Frames.Skip(groundAtTheLoad).Where(f => f.Topic == EachSecond && f.ValidAt >= Lost && f.ValidAt < Back).Select(f => f.ValidAt).Distinct().OrderBy(ut => ut));
        }

        [Theory]
        [InlineData(true, 170)]
        [InlineData(true, 230)]
        [InlineData(false, 170)]
        [InlineData(false, 230)]
        public async Task TheSeatReadsTheFirstTickAfterALoadInTheLossAsItIsTaken(bool routed, double loaded)
        {
            const double saved = 150;
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            var seat = await rig.OpenAsync(Seat);
            await seat.Client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = ChannelEngine.ConnectivityMetaTopic }));
            await rig.RunToAsync(saved);
            rig.Save();
            await rig.RunToAsync(loaded);
            await rig.LoadAsync(saved);
            var atTheLoad = seat.Frames.Count;
            var linksAtTheLoad = seat.Links.Count;
            await rig.RunToAsync(saved + 30);

            var late = seat.Frames.Skip(atTheLoad).Where(f => f.Staleness == Staleness.Recorded && f.ValidAt > saved).Select(f => f.ToString()).ToList();
            var links = seat.Links.Skip(linksAtTheLoad).ToList();
            Assert.True(late.Count == 0 && links.All(link => link.Contains("\"connected\":true")), string.Join(" | ", late.Concat(links.Take(4))));
        }

        /// <summary>
        /// The craft flown changes at <paramref name="switched"/>, while craft A is out of contact
        /// or back in it. The new craft's crew read its first tick as it is taken, and nobody else
        /// reads that tick sooner than the signal takes to reach them.
        /// </summary>
        [Theory]
        [InlineData(true, 150)]
        [InlineData(true, 250)]
        [InlineData(false, 150)]
        [InlineData(false, 250)]
        public async Task TheNewCraftsSeatReadsTheFirstTickAfterASwitchAsItIsTaken(bool toA, double switched)
        {
            const double delay = 5;
            await using var rig = await Rig.StartAsync(routed: true, delay);
            rig.Flown = ut => (ut < switched) == toA ? B : A;
            await rig.RunToAsync(10);
            var crew = await rig.OpenAsync(toA ? Seat : OtherSeat);
            var left = await rig.OpenAsync(toA ? OtherSeat : Seat);
            var ground = await rig.OpenAsync(Home);
            await rig.RunToAsync(switched);
            await rig.RunToAsync(Back + 90);

            bool OfTheNewCraftsFirstTick(Frame f) => f.ValidAt == switched && f.Value < OfB == toA;
            var first = crew.Frames.Where(f => f.Topic == EachSecond && OfTheNewCraftsFirstTick(f)).ToList();
            Assert.True(first.Count == 1 && first[0].Staleness == Staleness.Fresh && first[0].DeliveredAt == switched, "the crew got " + string.Join(" | ", first));

            var dark = toA && switched < Back;
            var others = new[] { (Screen: ground, Soonest: delay), (Screen: left, Soonest: 1.0) };
            foreach (var (screen, soonest) in others)
            {
                Assert.All(
                    screen.Frames.Where(OfTheNewCraftsFirstTick),
                    f => Assert.True(f.DeliveredAt >= (dark ? Back : switched + soonest), "sent early: " + f));
            }
        }

        /// <summary>
        /// A topic no lane keeps has no history to hand a page that opens late, so the recording is
        /// the only copy of what the craft read before it. The page is at the seat at 185, or was
        /// there from the start and was at home from 120 to 185.
        /// </summary>
        [Theory]
        [InlineData(true, false)]
        [InlineData(true, true)]
        [InlineData(false, false)]
        [InlineData(false, true)]
        public async Task APageThatComesToTheSeatLateInTheLossGetsEveryEarlierReadingOfItAtContact(bool routed, bool returns)
        {
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            var ground = await rig.OpenAsync(Home);
            var throughout = await rig.OpenAsync(Seat);
            var late = returns ? await rig.OpenAsync(Seat) : null;
            await rig.RunToAsync(120);
            if (late != null)
            {
                await rig.MoveAsync(late, Home);
            }
            await rig.RunToAsync(185);
            if (late != null)
            {
                await rig.MoveAsync(late, Seat);
            }
            else
            {
                late = await rig.OpenAsync(Seat);
            }
            await rig.RunToAsync(Back + 40);

            Assert.Equal(Seconds(Lost, Back + 40), late.InstantsOfA(NoLane).Where(ut => ut >= Lost && ut < Back + 40));
            NothingSentAgain("the late page", late);
            NothingSentAgain("the page there throughout", throughout);
            Assert.DoesNotContain(throughout.Frames, f => f.Staleness == Staleness.Recorded && f.ValidAt > 10);
            Assert.Equal(Seconds(Lost, Back), ground.InstantsOfA(NoLane).Where(ut => ut >= Lost && ut < Back));
        }

        /// <summary>
        /// A switch drops what the craft left behind had recorded on a topic no lane keeps, which
        /// then shows the new craft. The ground is told what it will never get.
        /// </summary>
        [Theory]
        [InlineData(true, false)]
        [InlineData(true, true)]
        [InlineData(false, false)]
        [InlineData(false, true)]
        public async Task ASwitchInTheLossTellsTheGroundOfTheReadingsItDrops(bool routed, bool full)
        {
            await using var rig = await Rig.StartAsync(routed, 5);
            rig.Flown = ut => ut >= 130 && ut < 160 ? B : A;
            if (full)
            {
                rig.Engine.SetRecorderBudgetForTests(4_000);
            }
            await rig.RunToAsync(10);
            var ground = await rig.OpenAsync(Home);
            var seat = await rig.OpenAsync(Seat);
            await rig.RunToAsync(Back + 60);

            var got = ground.Frames.Where(f => f.Topic == NoLane).ToList();
            Assert.Contains(got.Concat(ground.Withdrawn), f => f.GapSinceUt == Lost - 1 && f.ValidAt > 129 && f.ValidAt <= 130);
            Assert.DoesNotContain(seat.Frames.Concat(seat.Withdrawn), f => f.Topic == NoLane && f.GapSinceUt < 129);
        }

        /// <summary>
        /// The release of a long recording is spread over the ticks after contact, and a page can
        /// open at the seat while it runs. Its lane hands it the history at once, so the rest of
        /// the release has nothing for it.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task APageOpenedAtTheSeatAfterContactIsSentNoReadingTwice(bool routed)
        {
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            await rig.OpenAsync(Home);
            await rig.RunToAsync(Back + 30);
            var late = await rig.OpenAsync(Seat);
            await rig.RunToAsync(Back + 60);

            foreach (var copies in late.Frames.GroupBy(f => (f.Topic, f.ValidAt)).Where(sent => sent.Count() > 1))
            {
                Assert.Fail("sent twice: " + string.Join(" | ", copies));
            }
        }

        /// <summary>
        /// A full recorder drops the oldest of the loss. The ground is told where that hole starts,
        /// which a live reading after contact does not move, and so is a page that left the seat
        /// while it was being made. A page that read the craft live throughout has no hole.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task AFullRecorderTellsEachReaderOfTheHoleItHas(bool routed)
        {
            await using var rig = await Rig.StartAsync(routed, 5);
            await rig.RunToAsync(10);
            var ground = await rig.OpenAsync(Home);
            var throughout = await rig.OpenAsync(Seat);
            var away = await rig.OpenAsync(Seat);
            await rig.RunToAsync(Lost - 1);
            rig.Engine.SetRecorderBudgetForTests(12_000);
            await rig.RunToAsync(Lost + 10);
            await rig.MoveAsync(away, Home);
            await rig.RunToAsync(190);
            await rig.MoveAsync(away, Seat);
            await rig.RunToAsync(Back + 60);

            foreach (var (who, screen) in new[] { ("the ground", ground), ("the page that left", away) })
            {
                var recorded = screen.Frames.Where(f => f.Topic == NoLane && f.ValidAt > Lost + 10 && f.Staleness == Staleness.Recorded).ToList();
                Assert.True(recorded.Count > 0 && recorded[0].ValidAt > Lost + 11, who + " lost nothing, so there is no hole to tell");
                Assert.Equal(Lost - 1, recorded[0].GapSinceUt);
                Assert.All(recorded.Skip(1), f => Assert.Null(f.GapSinceUt));
            }
            Assert.DoesNotContain(throughout.Frames, f => f.GapSinceUt != null);
        }

        private sealed class Aboard : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "crew-aboard-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Channel(EachSecond, SampleKind.Continuous, 1000),
                    Channel(OnChange, SampleKind.Discrete, 30),
                    Channel(NoLane, SampleKind.Continuous, 1000),
                },
            };

            private static ChannelDeclaration Channel(string topic, SampleKind kind, double keyframe) => new ChannelDeclaration
            {
                Kind = kind,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Recordable = true,
                Delay = DelayRole.Delayed,
                Emission = new EmissionPolicy(keyframeIntervalUt: keyframe, quantum: EmissionQuantum.Absolute(0)),
            };

            public void Register(IUplinkHost host)
            {
                host.AddChannelSource(EachSecond, snapshot => Read(snapshot, ut => ut));
                host.AddChannelSource(OnChange, snapshot => Read(snapshot, ut => Math.Floor(ut / 25.0)));
                host.AddChannelSource(NoLane, snapshot => Read(snapshot, ut => ut));
                ((ICraftLaneHost)host).FollowActiveCraft(EachSecond);
                ((ICraftLaneHost)host).FollowActiveCraft(OnChange);
            }

            private static object? Read(KspSnapshot? snapshot, Func<double, double> reading) =>
                snapshot != null
                && snapshot.Values.TryGetValue("vessel", out var vessel)
                && vessel is Dictionary<string, object?> read
                && read["identity"] is Dictionary<string, object?> identity
                    ? reading(snapshot.Ut) + ((string)identity["id"]! == A ? 0.0 : OfB)
                    : (object?)null;
        }

        /// <summary>The delay of the craft from its seat and from home, written inside the tick as the game's own ledger does.</summary>
        private sealed class Rows : ISitrepUplink
        {
            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "crew-aboard-rows-test", Version = "1.0.0" };

            public void Register(IUplinkHost host) => host.AddSampledSource(
                snapshot => snapshot.Values.TryGetValue("connected", out var heard) ? ((bool)heard!, (double)snapshot.Values["delay"]!) : ((bool, double)?)null,
                captured =>
                {
                    if (captured is not ValueTuple<bool, double>(var heard, var delay))
                    {
                        return;
                    }
                    var rows = new Dictionary<string, double> { [Seat] = 0.0 };
                    if (heard)
                    {
                        rows[Home] = delay;
                    }
                    host.SetActiveVesselDelays(rows);
                    ((ICommandReachWriter)host).SetAuthorityDelays(rows.Select(row => (row.Key, A, row.Value)).ToList());
                });
        }

        private sealed class Centre : ICommandCentreSource, ICommandCentre
        {
            public Centre(string id, CommandCentreKind kind)
            {
                Id = id;
                Kind = kind;
            }

            public string ProviderId => "crew-aboard-" + Id;

            public IEnumerable<ICommandCentre> Enumerate() => new ICommandCentre[] { this };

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
