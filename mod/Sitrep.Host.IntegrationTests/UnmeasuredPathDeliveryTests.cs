using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft in contact whose path home has not been measured has an unknown
    /// signal delay, not one of zero. What it says meanwhile is kept, and reaches
    /// each centre one signal delay after the instant it describes.
    /// </summary>
    public class UnmeasuredPathDeliveryTests
    {
        private const double Delay = 176;

        private static void Tick(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }
        }

        private static ScriptedContactGame Game(double seconds = Delay) =>
            new ScriptedContactGame { ActiveSeconds = seconds, UnmeasuredLeavesNoRows = true };

        private static IEnumerable<double> Heard(CentreView view, double fromUt) =>
            view.Telemetry.Where(t => t.ValidAt >= fromUt).Select(t => t.ValidAt);

        private static void ArrivedInTheirOwnTime(CentreView view, double fromUt, double seconds = Delay)
        {
            Assert.All(view.Telemetry.Where(t => t.ValidAt >= fromUt), t => Assert.Equal((t.ValidAt, t.ValidAt + seconds), (t.ValidAt, t.DeliveredAt)));
            Assert.All(view.Telemetry.Where(t => t.ValidAt >= fromUt), t => Assert.Equal(t.ValidAt, t.Value));
            Assert.All(view.LinkReports.Where(r => r.ValidAt >= fromUt), r => Assert.True(r.DeliveredAt >= r.ValidAt + seconds, "the link report of UT " + r.ValidAt + " arrived at " + r.DeliveredAt));
        }

        private static async Task<ReckonedVantageWorld> LoadedAt2000Async(ScriptedContactGame game)
        {
            var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            Tick(world, 1);
            await world.SettleAsync();
            game.ActivePathMeasured = false;
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), null, 2000);
            return world;
        }

        [Fact]
        public async Task AfterALoadNothingTheCraftSaysArrivesBeforeItsSignalDelayAndNothingIsLost()
        {
            var game = Game();
            await using var world = await LoadedAt2000Async(game);
            Tick(world, 2000.5, 2001);
            game.ActivePathMeasured = true;
            Tick(world, 2002, 2003, 2100, 2176);
            await world.SettleAsync();
            Assert.Empty(Heard(world.Far, 2000));
            Assert.Empty(Heard(world.Home, 2000));
            Assert.DoesNotContain(world.Far.LinkReports, r => r.ValidAt >= 2000);

            Tick(world, 2176.5, 2177, 2178, 2179, 2300);
            await world.SettleAsync();
            Assert.Equal(new[] { 2000.5, 2001, 2002, 2003, 2100 }, Heard(world.Far, 2000));
            Assert.Equal(new[] { 2000.5, 2001, 2002, 2003, 2100 }, Heard(world.Home, 2000));
            ArrivedInTheirOwnTime(world.Far, 2000);
            ArrivedInTheirOwnTime(world.Home, 2000);
            Assert.Contains(world.Far.LinkReports, r => r.ValidAt >= 2000 && r.Connected);
            Assert.All(world.Far.Telemetry.Where(t => t.ValidAt >= 2000), t => Assert.Null(t.GapSinceUt));
        }

        [Fact]
        public async Task ACraftWhosePathIsUnmeasuredFromTheFirstLookIsHeldToo()
        {
            var game = Game();
            game.ActivePathMeasured = false;
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            Tick(world, 1, 2);
            game.ActivePathMeasured = true;
            Tick(world, 3, 100);
            await world.SettleAsync();
            Assert.Empty(Heard(world.Far, 1));
            Assert.Empty(world.Far.LinkReports);

            Tick(world, 177, 178, 179);
            await world.SettleAsync();
            Assert.Equal(new[] { 1.0, 2, 3 }, Heard(world.Far, 1));
            ArrivedInTheirOwnTime(world.Far, 1);
        }

        /// <summary>
        /// Readings whose arrival was due before the path was measured all arrive
        /// when it is, stamped with that instant. The newest is what the screen
        /// draws as current, and the ones it supersedes go as recorded readings,
        /// which a busy socket never merges.
        /// </summary>
        [Fact]
        public async Task ReadingsAlreadyDueWhenThePathIsMeasuredAllArriveThenAndNotInThePast()
        {
            var game = Game(5);
            await using var world = await LoadedAt2000Async(game);
            Tick(world, 2001, 2002, 2003, 2010);
            await world.SettleAsync();
            Assert.Empty(Heard(world.Far, 2000));

            game.ActivePathMeasured = true;
            Tick(world, 2012, 2015, 2017);
            await world.SettleAsync();
            Assert.Equal(
                new[]
                {
                    (2001.0, 2012.0, Staleness.Recorded),
                    (2002, 2012, Staleness.Recorded),
                    (2003, 2012, Staleness.Fresh),
                    (2010, 2015, Staleness.Fresh),
                    (2012, 2017, Staleness.Fresh),
                },
                world.Far.Telemetry.Where(t => t.ValidAt >= 2000).OrderBy(t => t.ValidAt).Select(t => (t.ValidAt, t.DeliveredAt, t.Staleness)));
        }

        [Fact]
        public async Task EverythingSaidBeforeADelayOfZeroIsMeasuredArrivesWithTheTicksOwnReading()
        {
            var game = Game(0);
            await using var world = await LoadedAt2000Async(game);
            Tick(world, 2001, 2002);
            await world.SettleAsync();
            Assert.Empty(Heard(world.Far, 2000));

            game.ActivePathMeasured = true;
            Tick(world, 2003);
            await world.SettleAsync();
            Assert.Equal(
                new[] { (2001.0, 2003.0, Staleness.Recorded), (2002, 2003, Staleness.Recorded), (2003, 2003, Staleness.Fresh) },
                world.Far.Telemetry.Where(t => t.ValidAt >= 2000).OrderBy(t => t.ValidAt).Select(t => (t.ValidAt, t.DeliveredAt, t.Staleness)));
        }

        /// <summary>
        /// The delay read can lose the path one tick before the link is reported
        /// down. The craft was measured in this contact, so its last delay stands
        /// and the loss is reported as ever.
        /// </summary>
        [Fact]
        public async Task APathLostATickBeforeTheLinkKeepsItsLastDelayAndTheLossIsStillReported()
        {
            var game = Game();
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            Tick(world, 1, 2, 300);
            game.ActivePathMeasured = false;
            Tick(world, 301);
            await world.SettleAsync();
            Assert.DoesNotContain(301, Heard(world.Far, 1));

            game.ActiveConnected = false;
            Tick(world, 302, 303, 470);
            await world.SettleAsync();
            Assert.DoesNotContain(301, Heard(world.Far, 1));
            Assert.DoesNotContain(world.Far.LinkReports, r => !r.Connected);

            Tick(world, 477, 478, 479);
            await world.SettleAsync();
            Assert.Contains(301, Heard(world.Far, 1));
            ArrivedInTheirOwnTime(world.Far, 1);
            Assert.Contains(world.Far.LinkReports, r => !r.Connected && r.ValidAt == 302 && r.DeliveredAt == 302 + Delay);
        }

        [Fact]
        public async Task ALinkRegainedBeforeItsPathIsMeasuredReleasesNothingUntilItIs()
        {
            var game = Game();
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            Tick(world, 1, 2, 300);
            game.ActiveConnected = false;
            game.ActivePathMeasured = false;
            Tick(world, 301, 302, 600);
            await world.SettleAsync();
            Assert.Equal(300, world.Far.Telemetry.Max(t => t.ValidAt));

            game.ActiveConnected = true;
            Tick(world, 601, 602);
            await world.SettleAsync();
            Assert.Equal(300, world.Far.Telemetry.Max(t => t.ValidAt));
            Assert.DoesNotContain(world.Far.LinkReports, r => r.Connected && r.ValidAt >= 601);

            game.ActivePathMeasured = true;
            Tick(world, 603, 604, 700, 776);
            await world.SettleAsync();
            Assert.Equal(300, world.Far.Telemetry.Max(t => t.ValidAt));

            Tick(world, 777, 778, 779, 780, 876);
            await world.SettleAsync();
            Assert.Equal(new[] { 601.0, 602, 603, 604, 700 }, Heard(world.Far, 601));
            Assert.All(world.Far.Telemetry.Where(t => t.ValidAt >= 1), t => Assert.True(t.DeliveredAt >= t.ValidAt + Delay, t.ValidAt + " arrived at " + t.DeliveredAt));
        }

        [Fact]
        public async Task ASaveWithNoCommsNetworkDeliversAtOnce()
        {
            var game = Game(0);
            game.ActivePathMeasured = false;
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            world.Uplink.Inputs.SetNetworkModelled(false);
            Tick(world, 1, 2, 3);
            await world.SettleAsync();
            Assert.Subset(world.Far.Telemetry.Select(t => (t.ValidAt, t.DeliveredAt)).ToHashSet(), new HashSet<(double, double)> { (2, 2), (3, 3) });
        }

        [Fact]
        public async Task ACraftSwitchedToInASaveWithNoCommsNetworkIsHeardAtOnce()
        {
            var game = Game(0);
            game.ActivePathMeasured = false;
            await using var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            world.Uplink.Inputs.SetNetworkModelled(false);
            Tick(world, 1, 2);
            game.ActiveNow = "B";
            Tick(world, 3, 4);
            await world.SettleAsync();
            Assert.Contains((4.0, 4.0), world.Far.Telemetry.Select(t => (t.ValidAt, t.DeliveredAt)));
        }

        [Fact]
        public async Task ACraftMeasuredAtZeroDeliversAtOnce()
        {
            await using var world = await ReckonedVantageWorld.StartAsync(Game(0), watchTelemetry: true);
            Tick(world, 1, 2, 3);
            await world.SettleAsync();
            Assert.Equal(new[] { (1.0, 1.0), (2, 2), (3, 3) }, world.Far.Telemetry.Where(t => t.ValidAt >= 1).Select(t => (t.ValidAt, t.DeliveredAt)));
        }

        private const string Topic = ActiveVesselSwitchWindowTests.Topic;
        private const string VesselA = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string VesselB = "bbbbbbbb-0000-0000-0000-000000000000";

        /// <summary>One screen at home reading a recordable topic whose value is the instant it was taken.</summary>
        private sealed class HomeScreen : IAsyncDisposable
        {
            private readonly ChannelEngine _engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            private TestClient? _client;

            public ChannelEngine Engine => _engine;

            public static async Task<HomeScreen> OpenAsync()
            {
                var screen = new HomeScreen();
                screen._engine.RegisterUplink(new ActiveVesselSwitchWindowTests.SwitchWindowUplink());
                screen._engine.Start();
                screen._client = await TestClient.ConnectAsync(screen._engine.BoundPort, TestBudgets.Op);
                await SubscribeAsync(screen._client, Topic, TestBudgets.Op);
                return screen;
            }

            /// <summary>Ticks once at each instant with <paramref name="vessel"/> active, or no craft where it is null.</summary>
            public void Fly(string? vessel, double? delay, bool connected, params double[] uts)
            {
                foreach (var ut in uts)
                {
                    var snapshot = vessel == null
                        ? new KspSnapshot { Ut = ut, Values = new Dictionary<string, object?>() }
                        : ActiveVesselSwitchWindowTests.Snap(ut, vessel, delay, connected, onboard: ut);
                    TickAndWaitForOutboxes(_engine, ut, snapshot, TestBudgets.Op);
                }
            }

            /// <summary>Each reading heard since the last call, with the instant it was taken and the instant it arrived.</summary>
            public async Task<List<(double TakenAt, double ArrivedAt)>> HeardAsync() =>
                (await DrainAllStreamDataAsync(_client!, TestBudgets.Quiet))
                    .Where(f => f.Topic == Topic && f.Payload != null)
                    .Select(f => (Convert.ToDouble(f.Payload), f.Meta.DeliveredAt))
                    .ToList();

            public async ValueTask DisposeAsync()
            {
                if (_client != null)
                {
                    await _client.DisposeAsync();
                }
                _engine.Stop();
                _engine.Dispose();
            }
        }

        [Fact]
        public async Task ARecordingOfABlackoutWaitsForTheDelayOfTheLinkThatCarriesIt()
        {
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, 10, true, 1, 2);
            screen.Fly(VesselA, null, false, 3, 4);
            screen.Fly(VesselA, null, true, 5, 6);
            screen.Fly(VesselA, 10, true, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17);
            Assert.Equal(
                new[] { (1.0, 11.0), (2, 12), (3, 17), (4, 17), (5, 15), (6, 16), (7, 17) },
                (await screen.HeardAsync()).OrderBy(h => h.TakenAt));
        }

        [Fact]
        public async Task ALinkLostBeforeThePathIsMeasuredKeepsWhatWasSaid()
        {
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, null, true, 1, 2);
            screen.Fly(VesselA, null, false, 3, 4);
            Assert.Empty(await screen.HeardAsync());

            screen.Fly(VesselA, 10, true, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15);
            Assert.Equal(
                new[] { (1.0, 11.0), (2, 12), (3, 15), (4, 15), (5, 15) },
                (await screen.HeardAsync()).OrderBy(h => h.TakenAt));
        }

        [Fact]
        public async Task ACraftSwitchedToIsHeardFromItsFirstReadingOnceItsPathIsMeasured()
        {
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, 30, true, 1, 2);
            screen.Fly(VesselB, null, true, 3, 4);
            screen.Fly(VesselB, 5, true, 5, 6, 7, 8, 9, 10);
            Assert.Equal(new[] { (3.0, 8.0), (4, 9), (5, 10) }, (await screen.HeardAsync()).Where(h => h.TakenAt >= 3));
        }

        [Fact]
        public async Task WhatACraftSaidUnmeasuredIsNotHeardAsTheNextCrafts()
        {
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, null, true, 1, 2);
            screen.Fly(VesselB, 5, true, 3, 4, 7, 8, 9);
            Assert.Equal(new[] { (3.0, 8.0), (4, 9) }, await screen.HeardAsync());
        }

        [Fact]
        public async Task TheSameCraftFlownAgainAfterNoCraftIsMeasuredAfresh()
        {
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, 5, true, 1, 2, 6, 7);
            screen.Fly(null, null, true, 8, 9, 11, 12, 13);
            screen.Fly(VesselA, null, true, 20, 21);
            Assert.DoesNotContain(await screen.HeardAsync(), h => h.TakenAt >= 20);

            screen.Fly(VesselA, 5, true, 22, 25, 26, 27);
            Assert.Equal(new[] { (20.0, 25.0), (21, 26), (22, 27) }, await screen.HeardAsync());
        }

        [Fact]
        public async Task ACraftLeftBeforeItsPathIsMeasuredIsNeverHeardAtNoDelay()
        {
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, null, true, 1, 2);
            screen.Fly(null, null, true, 3, 4, 5);
            Assert.Empty(await screen.HeardAsync());
            Assert.Equal(0, screen.Engine.RecordedBytes);
        }

        [Fact]
        public async Task APathNeverMeasuredHoldsNoMoreThanTheRecordersBudgetAndKeepsTheNewest()
        {
            const int Capacity = 100;
            await using var screen = await HomeScreen.OpenAsync();
            screen.Fly(VesselA, null, true, 1, 2);
            var perSample = screen.Engine.RecordedBytes / 2;
            Assert.True(perSample > 0);
            screen.Engine.SetRecorderBudgetForTests(perSample * Capacity);
            screen.Fly(VesselA, null, true, Enumerable.Range(3, 148).Select(ut => (double)ut).ToArray());
            Assert.InRange(screen.Engine.RecordedBytes, 1, perSample * Capacity);

            screen.Fly(VesselA, 200, true, Enumerable.Range(151, 200).Select(ut => (double)ut).ToArray());
            var heard = await screen.HeardAsync();
            Assert.Equal(0, screen.Engine.RecordedBytes);
            Assert.InRange(heard.Count, Capacity - Capacity / 20, Capacity);
            Assert.Equal((150.0, 350.0), heard.Last());
            Assert.All(heard, h => Assert.Equal(h.TakenAt + 200, h.ArrivedAt));
        }
    }
}
