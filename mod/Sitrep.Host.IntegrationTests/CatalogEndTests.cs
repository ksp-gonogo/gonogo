using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host.Comms;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A destroyed craft stays in each command centre's catalog, marked with how
    /// that centre learned of its end, until the player dismisses it there. The
    /// relay is three hundred light-seconds from the far station and six hundred
    /// from home, and is destroyed in contact at 1000.
    /// </summary>
    public class CatalogEndTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Relay = ScriptedContactGame.RelayGuid;
        private const double T0 = 1000.0;

        private sealed class Seated : System.IAsyncDisposable
        {
            public ReckonedVantageWorld World = null!;
            public TestClient FarClient = null!;
            public CentreView FarView = null!;
            public TestClient HomeClient = null!;
            public CentreView HomeView = null!;

            public async Task TickAsync(params double[] uts)
            {
                foreach (var ut in uts)
                {
                    World.Tick(ut);
                }
                await ReckonedVantageWorld.SettleAsync(FarClient, FarView);
                await ReckonedVantageWorld.SettleAsync(HomeClient, HomeView);
            }

            public async ValueTask DisposeAsync()
            {
                await FarClient.DisposeAsync();
                await HomeClient.DisposeAsync();
                await World.DisposeAsync();
            }
        }

        private static async Task<Seated> SeatedAsync(int crew = 0, CraftCapability? capability = null)
        {
            var world = await ReckonedVantageWorld.StartAsync(new ScriptedContactGame { RelaySeenFromHomeSeconds = 900.0, RelayCrew = crew, RelayCapability = capability });
            var (farClient, farView) = await world.SitDownAtAsync(Far, SystemViewProvider.CatalogTopic);
            var (homeClient, homeView) = await world.SitDownAtAsync(Home, SystemViewProvider.CatalogTopic);
            var seated = new Seated { World = world, FarClient = farClient, FarView = farView, HomeClient = homeClient, HomeView = homeView };
            await seated.TickAsync(1, 2, 700, 702, 950, 952);
            return seated;
        }

        /// <summary>Sends a dismissal from <paramref name="client"/>'s centre and returns the command's answer, as JSON.</summary>
        private static async Task<string> DismissAsync(TestClient client, string vesselId)
        {
            await client.SendAsync(EnvelopeCodec.WriteCommandRequest(new CommandRequest<object?>
            {
                Type = "command-request",
                RequestId = "dismiss-" + vesselId,
                Command = ContactPlanSource.DismissCommand,
                Args = new System.Collections.Generic.Dictionary<string, object?> { ["vesselId"] = vesselId },
                SentAt = 0.0,
            }));
            var response = await ReceiveTypedAsync<CommandResponse<object?>>(client, TestBudgets.Op);
            return JsonSerializer.Serialize(response.Result);
        }

        private static RosterPlaceSource? EndSource(CentreView view)
        {
            var field = view.Vessel(Relay)!.Value.GetProperty("endSource");
            return field.ValueKind == JsonValueKind.Null ? null : (RosterPlaceSource)field.GetInt32();
        }

        [Fact]
        public async Task ADestroyedCraftStaysListedLongAfterItsEndArrives()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 603, T0 + 604, T0 + 50_000, T0 + 50_002);

            Assert.Equal(RosterPlaceSource.Heard, EndSource(seated.FarView));
            Assert.Equal(RosterPlaceSource.Heard, EndSource(seated.HomeView));
        }

        [Fact]
        public async Task ARecoveredCraftLeavesTheListWhenWordOfItArrives()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay(CraftEnd.Recovered);
            await seated.TickAsync(T0, T0 + 2, T0 + 299);
            Reckoned.True(seated.FarView.Vessel(Relay) != null, "the far station dropped a recovered craft before word of it could arrive");

            await seated.TickAsync(T0 + 303, T0 + 304, T0 + 305);
            Assert.Null(seated.FarView.Vessel(Relay));
        }

        /// <summary>A craft docked into another leaves the game with no word of how, and leaves the list.</summary>
        [Fact]
        public async Task ACraftThatLeavesWithNoWordOfHowLeavesTheList()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay(null);
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Null(seated.FarView.Vessel(Relay));
        }

        [Fact]
        public async Task ADismissedCraftLeavesOnlyTheCatalogOfTheCentreThatDismissedIt()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 603, T0 + 604);
            Assert.NotNull(EndSource(seated.FarView));

            Assert.Contains("\"success\":true", await DismissAsync(seated.FarClient, Relay), System.StringComparison.OrdinalIgnoreCase);
            await seated.TickAsync(T0 + 700, T0 + 701, T0 + 702);

            Assert.Null(seated.FarView.Vessel(Relay));
            Assert.Equal(RosterPlaceSource.Heard, EndSource(seated.HomeView));
        }

        /// <summary>The far station hears of the end at 1300, home at 1600: a dismissal sent from home before then changes nothing.</summary>
        [Fact]
        public async Task ADismissalSentBeforeTheEndHasArrivedChangesNothing()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304);

            Assert.Contains("\"success\":true", await DismissAsync(seated.HomeClient, Relay), System.StringComparison.OrdinalIgnoreCase);
            await seated.TickAsync(T0 + 400, T0 + 401, T0 + 603, T0 + 604, T0 + 605);

            Assert.Equal(RosterPlaceSource.Heard, EndSource(seated.HomeView));
        }

        private static CatalogCrew? Crew(CentreView view)
        {
            var field = view.Vessel(Relay)!.Value.GetProperty("crew");
            return field.ValueKind == JsonValueKind.Null ? null : (CatalogCrew)field.GetInt32();
        }

        [Fact]
        public async Task ACrewedCraftHeardDestroyedListsItsCrewAsLost()
        {
            await using var seated = await SeatedAsync(crew: 2);
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Equal(CatalogCrew.Lost, Crew(seated.FarView));
        }

        /// <summary>A sighting says nothing of the crew, so a craft only seen destroyed has its crew presumed lost.</summary>
        [Fact]
        public async Task ACrewedCraftSeenDestroyedListsItsCrewAsPresumedLost()
        {
            await using var seated = await SeatedAsync(crew: 2);
            seated.World.Game.RelayConnected = false;
            await seated.TickAsync(980, 982);
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Equal(RosterPlaceSource.Seen, EndSource(seated.FarView));
            Assert.Equal(CatalogCrew.PresumedLost, Crew(seated.FarView));
        }

        private static CatalogEnd? EndKind(CentreView view)
        {
            var field = view.Vessel(Relay)!.Value.GetProperty("endKind");
            return field.ValueKind == JsonValueKind.Null ? null : (CatalogEnd)field.GetInt32();
        }

        [Fact]
        public async Task ACraftTheStationEndedStaysListedAsTerminatedAndItsCrewAsLost()
        {
            await using var seated = await SeatedAsync(crew: 2);
            seated.World.Game.DestroyRelay(CraftEnd.Terminated);
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Equal(CatalogEnd.Terminated, EndKind(seated.FarView));
            Assert.Equal(CatalogCrew.Lost, Crew(seated.FarView));
        }

        /// <summary>The player gave the order at the home centre, so it has the craft gone at once while the other station waits on the light.</summary>
        [Fact]
        public async Task ACraftTheStationEndedIsGoneAtTheHomeCentreAtOnceAndElsewhereAfterTheLight()
        {
            await using var seated = await SeatedAsync();
            Assert.Equal(Far, seated.World.Engine.HomeCentre());
            seated.World.Game.DestroyRelay(CraftEnd.Terminated);
            await seated.TickAsync(T0, T0 + 2, T0 + 4);

            Assert.Equal(CatalogEnd.Terminated, EndKind(seated.FarView));
            Assert.Null(EndKind(seated.HomeView));

            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal(CatalogEnd.Terminated, EndKind(seated.HomeView));
        }

        /// <summary>A craft lost any other way is not known at the home centre before its light arrives.</summary>
        [Fact]
        public async Task ADestroyedCraftIsNotGoneAtTheHomeCentreBeforeItsLightArrives()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 4);

            Assert.Null(EndKind(seated.FarView));
        }

        /// <summary>The game deletes a craft on rails that sinks too deep into an atmosphere. Each centre has it as lost when its light arrives, and not before.</summary>
        [Fact]
        public async Task ACraftTheGameDeletesInTheAirIsLostToEachCentreAtItsOwnDelay()
        {
            await using var seated = await SeatedAsync(capability: new CraftCapability(null, null, 200.0, false));
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 299);
            Assert.NotNull(seated.FarView.Vessel(Relay));
            Assert.Null(EndKind(seated.FarView));

            await seated.TickAsync(T0 + 303, T0 + 304, T0 + 305);
            Assert.Equal(CatalogEnd.Destroyed, EndKind(seated.FarView));
            Assert.Null(EndKind(seated.HomeView));

            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal(CatalogEnd.Destroyed, EndKind(seated.HomeView));
        }

        private static int? Count(CentreView view, string field)
        {
            var value = view.Vessel(Relay)!.Value.GetProperty(field);
            return value.ValueKind == JsonValueKind.Null ? null : value.GetInt32();
        }

        /// <summary>The roster's own word for the crew of a terminated craft reaches the catalog, whichever way the centre learned of the end.</summary>
        [Fact]
        public async Task ACraftTheStationEndedListsWhatTheRosterSaysOfItsCrew()
        {
            await using var seated = await SeatedAsync(crew: 3);
            seated.World.Game.DestroyRelay(CraftEnd.Terminated, new CrewAtEnd(dead: 1, missing: 2));
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Equal(1, Count(seated.FarView, "crewDead"));
            Assert.Equal(2, Count(seated.FarView, "crewMissing"));
        }

        [Fact]
        public async Task ADestroyedCraftListsNoCrewStatusFromTheRoster()
        {
            await using var seated = await SeatedAsync(crew: 3);
            seated.World.Game.DestroyRelay(CraftEnd.Destroyed, new CrewAtEnd(dead: 3, missing: 0));
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Null(Count(seated.FarView, "crewDead"));
            Assert.Null(Count(seated.FarView, "crewMissing"));
        }

        [Fact]
        public async Task ADestroyedCraftIsListedAsDestroyed()
        {
            await using var seated = await SeatedAsync();
            seated.World.Game.DestroyRelay();
            await seated.TickAsync(T0, T0 + 2, T0 + 303, T0 + 304, T0 + 305);

            Assert.Equal(CatalogEnd.Destroyed, EndKind(seated.FarView));
        }
    }
}
