using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Sitrep.Host.Crash;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A game saved while word of a craft's end is still crossing. The relay is
    /// destroyed at 1000, three hundred light-seconds from the far station, which
    /// is the home centre, and six hundred from the other, and the game is saved
    /// five seconds later. A load tells each station when it was always due to
    /// hear, and no sooner.
    /// </summary>
    public class CraftEndSavedTests
    {
        private const string Near = ScriptedContactGame.Far;
        private const string Distant = ScriptedContactGame.Home;
        private const string Relay = ScriptedContactGame.RelayGuid;
        private const double EndUt = 1000.0;
        private const double SaveUt = 1005.0;

        private sealed class Seated : IAsyncDisposable
        {
            public ReckonedVantageWorld World = null!;
            public ScriptedContactGame Game = null!;
            public CrashNewsSavedTests.TestCrashUplink Crashes = null!;
            public TestClient NearClient = null!;
            public CentreView NearView = null!;
            public TestClient DistantClient = null!;
            public CentreView DistantView = null!;

            public static async Task<Seated> StartAsync(ScriptedContactGame game)
            {
                var crashes = new CrashNewsSavedTests.TestCrashUplink(signalDelay: false);
                var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(crashes));
                var (nearClient, nearView) = await world.SitDownAtAsync(Near, SystemViewProvider.CatalogTopic, CrashTopics.LastCrashTopic);
                var (distantClient, distantView) = await world.SitDownAtAsync(Distant, SystemViewProvider.CatalogTopic);
                return new Seated
                {
                    World = world, Game = game, Crashes = crashes,
                    NearClient = nearClient, NearView = nearView, DistantClient = distantClient, DistantView = distantView,
                };
            }

            public async Task TickAsync(params double[] uts)
            {
                foreach (var ut in uts)
                {
                    Game.ActiveValue = ut;
                    World.Tick(ut);
                }
                await World.SettleAsync(NearClient, NearView);
                await World.SettleAsync(DistantClient, DistantView);
            }

            public Task RunAsync(double from, double until) =>
                TickAsync(Enumerable.Range(0, (int)(until - from) + 1).Select(i => from + i).ToArray());

            public async ValueTask DisposeAsync()
            {
                await NearClient.DisposeAsync();
                await DistantClient.DisposeAsync();
                await World.DisposeAsync();
            }
        }

        private static (CatalogEnd Kind, RosterPlaceSource Source, double Ut)? End(CentreView view)
        {
            var row = view.Vessel(Relay);
            Assert.True(row != null, "the relay is not in the catalog");
            var kind = row!.Value.GetProperty("endKind");
            return kind.ValueKind == JsonValueKind.Null
                ? null
                : ((CatalogEnd)kind.GetInt32(), (RosterPlaceSource)row.Value.GetProperty("endSource").GetInt32(), row.Value.GetProperty("endedUt").GetDouble());
        }

        /// <summary>Flies to the save, with the relay ended at 1000, and loads that save into this run or a fresh one.</summary>
        /// <param name="edit">Changes what the save holds of the news on its way, as another version would have written it.</param>
        /// <param name="wreckLink">The link the game gives the wreck while its list still holds it, up to and past the save, or null where the craft leaves the list as it is destroyed.</param>
        private static async Task<Seated> LoadedAsync(
            bool intoAFreshStart, bool inContact = true, CraftEnd end = CraftEnd.Destroyed, bool crashReport = true, int crew = 0, Func<string, string>? edit = null, bool? wreckLink = null)
        {
            ScriptedContactGame NewGame() => new ScriptedContactGame { TracksBySight = !inContact, RelayCrew = crew };
            var seated = await Seated.StartAsync(NewGame());
            await seated.TickAsync(1, 2, 300, 302, 650, 652, 950, 952);
            if (!inContact)
            {
                seated.Game.RelayConnected = false;
                await seated.TickAsync(980, 982);
            }
            await seated.TickAsync(999, EndUt);
            if (crashReport)
            {
                seated.Crashes.Crash(EndUt, Relay);
            }
            seated.Game.DestroyRelay(end);
            if (wreckLink is bool linked)
            {
                seated.Game.RelayWreckListed = true;
                seated.Game.RelayConnected = linked;
            }
            await seated.TickAsync(1001, 1002, SaveUt);
            var delivery = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(seated.World.Engine.DeliverySnapshotNow()))!;
            var heard = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(seated.World.Engine.HeardSnapshotNow()!))!;
            if (edit != null)
            {
                delivery.Sections["newsInFlight"] = edit(delivery.Sections["newsInFlight"]);
            }

            if (intoAFreshStart)
            {
                await seated.DisposeAsync();
                var game = NewGame();
                game.RelayConnected = inContact;
                game.DestroyRelay(how: null);
                seated = await Seated.StartAsync(game);
            }
            seated.World.Engine.NoteGameLoaded(delivery, heard, SaveUt);
            return seated;
        }

        [Theory]
        [InlineData(true, true)]
        [InlineData(true, false)]
        [InlineData(false, true)]
        [InlineData(false, false)]
        public async Task ACraftDestroyedJustBeforeASaveIsListedDestroyedWhenWordOfItIsDue(bool intoAFreshStart, bool inContact)
        {
            var source = inContact ? RosterPlaceSource.Heard : RosterPlaceSource.Seen;
            await using var seated = await LoadedAsync(intoAFreshStart, inContact);

            await seated.RunAsync(1006, 1298);
            Assert.Null(End(seated.NearView));
            Assert.Null(End(seated.DistantView));

            await seated.RunAsync(1299, 1306);
            var atNear = End(seated.NearView);
            Assert.Equal((CatalogEnd.Destroyed, source), (atNear?.Kind, atNear?.Source));
            Assert.InRange(atNear!.Value.Ut, EndUt, EndUt + 1.0);
            Assert.False(seated.NearView.Vessel(Relay)!.Value.GetProperty("commsConnected").GetBoolean());

            await seated.RunAsync(1307, 1598);
            Assert.Null(End(seated.DistantView));
            if (inContact)
            {
                Assert.True(seated.DistantView.Vessel(Relay)!.Value.GetProperty("commsConnected").GetBoolean());
            }

            await seated.RunAsync(1599, 1606);
            Assert.Equal(atNear, End(seated.DistantView));

            await seated.TickAsync(3000, 3002, 20_000, 20_002);
            Assert.Equal(atNear, End(seated.NearView));
            Assert.Equal(atNear, End(seated.DistantView));
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ACraftDestroyedInContactWithNoCrashReportIsInContactUntilWordOfItIsDue(bool intoAFreshStart)
        {
            await using var seated = await LoadedAsync(intoAFreshStart, crashReport: false);

            await seated.RunAsync(1006, 1298);
            Assert.Null(End(seated.NearView));
            Assert.Equal((int)CatalogContact.InContact, seated.NearView.Vessel(Relay)!.Value.GetProperty("contact").GetInt32());

            await seated.RunAsync(1299, 1306);
            Assert.Equal(CatalogEnd.Destroyed, End(seated.NearView)?.Kind);
        }

        /// <summary>
        /// The craft being flown is destroyed and the player leaves for the Space
        /// Center. The game's list holds the wreck until the scene has changed,
        /// and the game is saved before that.
        /// </summary>
        [Theory]
        [InlineData(true, true)]
        [InlineData(true, false)]
        [InlineData(false, true)]
        [InlineData(false, false)]
        public async Task TheCraftBeingFlownIsListedDestroyedThoughTheSaveCameWhileTheGameStillHeldItsWreck(bool intoAFreshStart, bool wreckLink)
        {
            await using var seated = await LoadedAsync(intoAFreshStart, wreckLink: wreckLink);
            seated.Game.RelayWreckListed = false;

            await seated.RunAsync(1006, 1298);
            Assert.Null(End(seated.NearView));

            await seated.RunAsync(1299, 1306);
            Assert.Equal(CatalogEnd.Destroyed, End(seated.NearView)?.Kind);
            Assert.InRange(End(seated.NearView)!.Value.Ut, EndUt, EndUt + 1.0);
            Assert.NotNull(seated.NearView.Latest(CrashTopics.LastCrashTopic));

            await seated.RunAsync(1307, 1606);
            Assert.Equal(CatalogEnd.Destroyed, End(seated.DistantView)?.Kind);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ACraftRecoveredJustBeforeASaveLeavesEachListWhenWordOfItIsDue(bool intoAFreshStart)
        {
            await using var seated = await LoadedAsync(intoAFreshStart, end: CraftEnd.Recovered, crashReport: false);

            await seated.RunAsync(1006, 1298);
            Assert.NotNull(seated.NearView.Vessel(Relay));

            await seated.RunAsync(1299, 1306);
            Assert.Null(seated.NearView.Vessel(Relay));
            Assert.NotNull(seated.DistantView.Vessel(Relay));

            await seated.RunAsync(1599, 1606);
            Assert.Null(seated.DistantView.Vessel(Relay));
        }

        [Fact]
        public async Task ASecondSaveAndLoadOnTheWayStillBringsTheEndOnTime()
        {
            await using var first = await LoadedAsync(intoAFreshStart: true, crew: 2);
            await first.RunAsync(1006, 1400);
            Assert.NotNull(End(first.NearView));
            var delivery = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(first.World.Engine.DeliverySnapshotNow()))!;
            var heard = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(first.World.Engine.HeardSnapshotNow()!))!;

            var game = new ScriptedContactGame { TracksBySight = false };
            game.DestroyRelay(how: null);
            await using var second = await Seated.StartAsync(game);
            second.World.Engine.NoteGameLoaded(delivery, heard, 1400.0);

            await second.RunAsync(1401, 1598);
            Assert.NotNull(End(second.NearView));
            Assert.Null(End(second.DistantView));
            await second.RunAsync(1599, 1606);
            Assert.Equal(CatalogEnd.Destroyed, End(second.DistantView)?.Kind);
            Assert.Equal((int)CatalogCrew.Lost, second.DistantView.Vessel(Relay)!.Value.GetProperty("crew").GetInt32());
        }

        /// <summary>A save made before the end was kept has only the crash report: the craft goes out of contact with it, and is not called destroyed.</summary>
        [Fact]
        public async Task ASaveThatDoesNotHoldTheEndStillLoads()
        {
            await using var seated = await LoadedAsync(intoAFreshStart: true, edit: section =>
            {
                var root = JsonNode.Parse(section)!.AsObject();
                Assert.True(root.Remove("ends"), "the save holds no end");
                return root.ToJsonString();
            });

            await seated.RunAsync(1006, 1306);

            Assert.Null(End(seated.NearView));
            Assert.Equal((int)CatalogContact.Silent, seated.NearView.Vessel(Relay)!.Value.GetProperty("contact").GetInt32());
        }

        [Fact]
        public async Task AnEndThatIsNotWholeInTheSaveIsPassedOver()
        {
            await using var seated = await LoadedAsync(intoAFreshStart: true, edit: section =>
            {
                var root = JsonNode.Parse(section)!.AsObject();
                root["ends"] = new JsonArray("not an end", new JsonObject(), new JsonObject { ["craft"] = Relay, ["heard"] = new JsonObject { ["id"] = 3 }, ["centres"] = new JsonObject() });
                return root.ToJsonString();
            });

            await seated.RunAsync(1006, 1306);

            Assert.Null(End(seated.NearView));
            Assert.Equal((int)CatalogContact.Silent, seated.NearView.Vessel(Relay)!.Value.GetProperty("contact").GetInt32());
        }

        /// <summary>
        /// A relaunch of the same craft file is given the id the lost craft had.
        /// Home knows of the relaunch before word of the loss can reach it.
        /// </summary>
        [Theory]
        [InlineData(null)]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ARelaunchBeforeWordOfTheEndArrivesDoesNotTakeTheLostCraftOffTheList(bool? loadIntoAFreshStart)
        {
            await using var seated = loadIntoAFreshStart is bool fresh ? await LoadedAsync(fresh) : await Seated.StartAsync(new ScriptedContactGame { TracksBySight = false });
            if (loadIntoAFreshStart == null)
            {
                await seated.TickAsync(1, 2, 300, 302, 650, 652, 950, 952, 999, EndUt);
                seated.Game.DestroyRelay();
                await seated.TickAsync(1001, 1002, SaveUt);
            }

            await seated.RunAsync(1006, 1298);
            Assert.Null(End(seated.NearView));

            await seated.RunAsync(1299, 1306);
            Assert.Equal(CatalogEnd.Destroyed, End(seated.NearView)?.Kind);
            Assert.Null(End(seated.DistantView));

            await seated.RunAsync(1307, 1606);
            Assert.Equal(CatalogEnd.Destroyed, End(seated.DistantView)?.Kind);
        }
    }
}
