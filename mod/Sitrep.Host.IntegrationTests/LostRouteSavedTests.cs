using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft that loses its link at 990 and is destroyed at 1000, with the game
    /// saved at 1005. The home centre is three hundred light-seconds from it and
    /// the other station six hundred, so each still has it in contact at the save.
    /// Each reads it out of contact when it always would have, and no sooner.
    /// </summary>
    public class LostRouteSavedTests
    {
        private const string Near = ScriptedContactGame.Far;
        private const string Distant = ScriptedContactGame.Home;
        private const string Craft = ScriptedContactGame.RelayGuid;
        private const double LostUt = 990.0;
        private const double EndUt = 1000.0;
        private const double SaveUt = 1005.0;
        private const double CarrierHomeUt = 2000.0;
        private const string Token = "own-save";

        private sealed class Seated : IAsyncDisposable
        {
            public ReckonedVantageWorld World = null!;
            public CrashNewsSavedTests.TestCrashUplink Crashes = null!;
            public TestClient NearClient = null!;
            public CentreView NearView = null!;
            public TestClient DistantClient = null!;
            public CentreView DistantView = null!;
            public bool Carried;

            public static async Task<Seated> StartAsync(bool carried, bool alreadyGone = false)
            {
                var game = new ScriptedContactGame { TracksBySight = false };
                if (alreadyGone)
                {
                    game.RelayConnected = false;
                    game.DestroyRelay(how: null);
                }
                var crashes = new CrashNewsSavedTests.TestCrashUplink(signalDelay: false);
                var world = await ReckonedVantageWorld.StartAsync(game, beforeStart: engine => engine.RegisterUplink(crashes));
                if (carried)
                {
                    var plan = new ContactPlan(0.0, 100_000.0, 1000.0, new List<PairPlan>
                    {
                        Contact(ScriptedContactGame.Relay, ScriptedContactGame.Active, 900.0, 1100.0, 5.0),
                        Contact(ScriptedContactGame.Active, Near, CarrierHomeUt, null, 5.0),
                    }, 0, 0);
                    world.Engine.SetCentrePlans(_ => plan, () => 1);
                }
                var (nearClient, nearView) = await world.SitDownAtAsync(Near, SystemViewProvider.CatalogTopic);
                var (distantClient, distantView) = await world.SitDownAtAsync(Distant, SystemViewProvider.CatalogTopic);
                return new Seated
                {
                    World = world, Crashes = crashes, Carried = carried,
                    NearClient = nearClient, NearView = nearView, DistantClient = distantClient, DistantView = distantView,
                };
            }

            private static PairPlan Contact(string a, string b, double open, double? close, double light) =>
                new PairPlan(
                    a, b, 100_000.0, new[] { new ContactWindow(open, close) }, 0.0, 1000.0,
                    Enumerable.Repeat(light / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight, 101).ToArray());

            public async Task TickAsync(params double[] uts)
            {
                var game = World.Game;
                foreach (var ut in uts)
                {
                    if (Carried)
                    {
                        game.ActiveConnected = ut < 900.0;
                        game.ActiveLinkedToRelaySeconds = game.RelayExists && ut >= 900.0 && ut < 1100.0 ? 5.0 : (double?)null;
                    }
                    game.ActiveValue = ut;
                    World.Tick(ut);
                }
                await World.SettleAsync(NearClient, NearView);
                await World.SettleAsync(DistantClient, DistantView);
            }

            public Task RunAsync(double from, double until) =>
                TickAsync(Enumerable.Range(0, (int)(until - from) + 1).Select(i => from + i).ToArray());

            public async Task FlyToTheSaveAsync()
            {
                await TickAsync(1, 2, 300, 302, 650, 652, 898, 900, 950, 952, LostUt - 1.0);
                World.Game.RelayConnected = false;
                await RunAsync(LostUt, EndUt);
                if (Carried)
                {
                    Crashes.Crash(EndUt, Craft);
                }
                World.Game.DestroyRelay();
                await RunAsync(EndUt + 1.0, SaveUt);
            }

            public (DeliverySnapshot Delivery, HeardSnapshot Heard) Save(double ut)
            {
                var delivery = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(World.Engine.DeliverySnapshotNow()))!;
                var heard = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(World.Engine.HeardSnapshotNow()!))!;
                World.Engine.NoteSaved(delivery, heard, ut, token: Token);
                return (delivery, heard);
            }

            public async ValueTask DisposeAsync()
            {
                await NearClient.DisposeAsync();
                await DistantClient.DisposeAsync();
                await World.DisposeAsync();
            }
        }

        private static CatalogContact ContactAt(CentreView view)
        {
            var row = view.Vessel(Craft);
            Assert.True(row != null, "the craft is not in the catalog");
            return (CatalogContact)row!.Value.GetProperty("contact").GetInt32();
        }

        private static async Task EachStationLosesItOnTimeAsync(Seated seated, double from)
        {
            await seated.RunAsync(from, LostUt + 298.0);
            Assert.Equal(CatalogContact.InContact, ContactAt(seated.NearView));
            Assert.Equal(CatalogContact.InContact, ContactAt(seated.DistantView));

            await seated.RunAsync(LostUt + 299.0, LostUt + 302.0);
            Assert.NotEqual(CatalogContact.InContact, ContactAt(seated.NearView));

            await seated.RunAsync(LostUt + 303.0, LostUt + 598.0);
            Assert.Equal(CatalogContact.InContact, ContactAt(seated.DistantView));

            await seated.RunAsync(LostUt + 599.0, LostUt + 602.0);
            Assert.NotEqual(CatalogContact.InContact, ContactAt(seated.DistantView));
        }

        private static async Task<Seated> LoadedAsync(bool carried, bool intoAFreshStart, Func<string, string>? edit = null)
        {
            var seated = await Seated.StartAsync(carried);
            await seated.FlyToTheSaveAsync();
            var (delivery, heard) = seated.Save(SaveUt);
            if (edit != null)
            {
                delivery.Sections["newsInFlight"] = edit(delivery.Sections["newsInFlight"]);
            }
            if (intoAFreshStart)
            {
                await seated.DisposeAsync();
                seated = await Seated.StartAsync(carried, alreadyGone: true);
            }
            else
            {
                seated.World.Engine.NoteLoadStarted();
            }
            seated.World.Engine.NoteGameLoaded(delivery, heard, SaveUt, token: Token);
            return seated;
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task WithNoLoadEachStationLosesItOneSignalDelayAfterItsLink(bool carried)
        {
            await using var seated = await Seated.StartAsync(carried);
            await seated.FlyToTheSaveAsync();

            await EachStationLosesItOnTimeAsync(seated, SaveUt + 1.0);
        }

        /// <param name="carried">Whether another craft is in reach to take the crash report, which then waits there for a link home.</param>
        [Theory]
        [InlineData(false, false)]
        [InlineData(false, true)]
        [InlineData(true, false)]
        [InlineData(true, true)]
        public async Task AfterALoadEachStationLosesItWhenItAlwaysWouldHave(bool carried, bool intoAFreshStart)
        {
            await using var seated = await LoadedAsync(carried, intoAFreshStart);

            await EachStationLosesItOnTimeAsync(seated, SaveUt + 1.0);
        }

        [Fact]
        public async Task ASecondSaveAndLoadOnTheWayStillTellsTheFartherStationOnTime()
        {
            await using var first = await LoadedAsync(carried: false, intoAFreshStart: true);
            await first.RunAsync(SaveUt + 1.0, 1400.0);
            Assert.NotEqual(CatalogContact.InContact, ContactAt(first.NearView));
            var (delivery, heard) = first.Save(1400.0);

            await using var second = await Seated.StartAsync(carried: false, alreadyGone: true);
            second.World.Engine.NoteGameLoaded(delivery, heard, 1400.0, token: Token);

            await second.RunAsync(1401.0, LostUt + 598.0);
            Assert.NotEqual(CatalogContact.InContact, ContactAt(second.NearView));
            Assert.Equal(CatalogContact.InContact, ContactAt(second.DistantView));
            await second.RunAsync(LostUt + 599.0, LostUt + 602.0);
            Assert.NotEqual(CatalogContact.InContact, ContactAt(second.DistantView));
        }

        /// <summary>A save without word of the lost route, or with an entry that is not whole, still loads: each station is told at the load.</summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task ASaveThatDoesNotHoldTheLostRouteStillLoads(bool notWhole)
        {
            await using var seated = await LoadedAsync(carried: false, intoAFreshStart: true, edit: section =>
            {
                var root = JsonNode.Parse(section)!.AsObject();
                Assert.NotEmpty(root["routes"]!.AsArray());
                root.Remove("routes");
                if (notWhole)
                {
                    root["routes"] = new JsonArray("not a route", new JsonObject(), new JsonObject { ["craft"] = Craft, ["reach"] = new JsonObject { ["id"] = 3 }, ["centres"] = new JsonObject() });
                }
                return root.ToJsonString();
            });

            await seated.RunAsync(SaveUt + 1.0, SaveUt + 10.0);

            Assert.NotEqual(CatalogContact.InContact, ContactAt(seated.NearView));
            Assert.NotEqual(CatalogContact.InContact, ContactAt(seated.DistantView));
        }
    }
}
