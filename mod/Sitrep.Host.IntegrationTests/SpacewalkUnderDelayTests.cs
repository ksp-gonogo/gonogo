using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// When a spacewalk reaches a command centre: as the craft the kerbal left is
    /// heard there, the far station three hundred light-seconds from the relay and
    /// the home station six hundred. The landed craft is one second from both.
    /// </summary>
    public class SpacewalkUnderDelayTests
    {
        private const double T0 = 1000.0;
        private const string Topic = VesselViewProvider.EvaCrewTopic;
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Relay = ScriptedContactGame.RelayGuid;
        private const string Lander = ScriptedContactGame.ActiveGuid;
        private const string Jebediah = "jebediah";
        private const string Valentina = "valentina";

        private static readonly double[] WarmUp = { 1, 2, 700, 702 };

        private sealed class Seated : System.IAsyncDisposable
        {
            public ReckonedVantageWorld World = null!;
            private readonly List<(TestClient Client, CentreView View)> _seats = new List<(TestClient, CentreView)>();

            public ScriptedContactGame Game => World.Game;

            public async Task<CentreView> SitAtAsync(string centre)
            {
                var seat = await World.SitDownAtAsync(centre, Topic, SystemViewProvider.CatalogTopic);
                _seats.Add(seat);
                return seat.View;
            }

            public async Task TickAsync(params double[] uts)
            {
                foreach (var ut in uts)
                {
                    World.Tick(ut);
                }
                foreach (var (client, view) in _seats)
                {
                    await ReckonedVantageWorld.SettleAsync(client, view);
                }
            }

            public async ValueTask DisposeAsync()
            {
                foreach (var (client, _) in _seats)
                {
                    await client.DisposeAsync();
                }
                await World.DisposeAsync();
            }
        }

        private static async Task<Seated> StartAsync(ScriptedContactGame? game = null)
        {
            game ??= new ScriptedContactGame();
            game.Outside ??= new List<object?>();
            return new Seated { World = await ReckonedVantageWorld.StartAsync(game) };
        }

        private static List<object?> Listing(params object?[] kerbals) => kerbals.ToList();

        /// <summary>Who a centre lists as outside, each with an asterisk where the kerbal is marked loaded, or null where it has been told nothing.</summary>
        private static string? Outside(CentreView view)
        {
            var payload = view.Latest(Topic);
            if (payload == null || payload == "null")
            {
                return null;
            }
            using var doc = JsonDocument.Parse(payload);
            var kerbals = doc.RootElement.GetProperty("kerbals").EnumerateArray()
                .Select(k => k.GetProperty("kerbalVesselId").GetString() + (k.GetProperty("loaded").GetBoolean() ? "*" : ""))
                .OrderBy(k => k, System.StringComparer.Ordinal).ToList();
            Assert.Equal(kerbals.Count, doc.RootElement.GetProperty("count").GetInt32());
            return string.Join(",", kerbals);
        }

        [Fact]
        public async Task ASpacewalkStartsAndEndsAtEachCentreWhenTheCraftsOwnNewsOfItArrives()
        {
            await using var seated = await StartAsync(new ScriptedContactGame { ActiveNow = Relay, RelayCrew = 3 });
            var far = await seated.SitAtAsync(Far);
            var home = await seated.SitAtAsync(Home);
            await seated.TickAsync(WarmUp);
            Assert.Equal("", Outside(far));
            Assert.Equal("", Outside(home));

            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            seated.Game.RelayCrew = 2;
            await seated.TickAsync(T0, T0 + 2, T0 + 299);
            Reckoned.True(Outside(far) == "", "the far station was told of a spacewalk before the craft's news of it could arrive");

            await seated.TickAsync(T0 + 303, T0 + 304, T0 + 305);
            Assert.Equal("jebediah*", Outside(far));
            Assert.Equal(2, far.Vessel(Relay)!.Value.GetProperty("crewCount").GetInt32());
            Reckoned.True(Outside(home) == "", "home was told of a spacewalk when the far station heard of it");

            seated.Game.Outside = Listing();
            seated.Game.RelayCrew = 3;
            await seated.TickAsync(T0 + 400, T0 + 402, T0 + 599);
            Reckoned.True(Outside(home) == "", "home was told of a spacewalk before the craft's news of it could arrive");
            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal("jebediah*", Outside(home));
            Assert.Equal(2, home.Vessel(Relay)!.Value.GetProperty("crewCount").GetInt32());

            await seated.TickAsync(T0 + 690);
            Reckoned.True(Outside(far) == "jebediah*", "the far station was told of a boarding before its news could arrive");
            await seated.TickAsync(T0 + 703, T0 + 704, T0 + 705);
            Assert.Equal("", Outside(far));
            Reckoned.True(Outside(home) == "jebediah*", "home was told of a boarding before its news could arrive");
            await seated.TickAsync(T0 + 1003, T0 + 1004, T0 + 1005);
            Assert.Equal("", Outside(home));
        }

        [Fact]
        public async Task KerbalsOutsideTwoCraftAreEachHeardAtTheirOwnCraftsDelay()
        {
            await using var seated = await StartAsync();
            var home = await seated.SitAtAsync(Home);
            await seated.TickAsync(WarmUp);

            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Valentina, Lander));
            seated.Game.OutsideOnRails = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            await seated.TickAsync(T0, T0 + 2, T0 + 4, T0 + 599);
            Assert.Equal("valentina*", Outside(home));

            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal("jebediah,valentina*", Outside(home));
        }

        [Fact]
        public async Task ASwitchMarksTheKerbalsOfTheCraftTunedInToAtOnceFromWhatWasHeard()
        {
            await using var seated = await StartAsync();
            var home = await seated.SitAtAsync(Home);
            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Valentina, Lander));
            seated.Game.OutsideOnRails = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            await seated.TickAsync(WarmUp);
            Assert.Equal("jebediah,valentina*", Outside(home));

            seated.Game.ActiveNow = Relay;
            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            seated.Game.OutsideOnRails = Listing(ScriptedContactGame.Kerbal(Valentina, Lander));
            await seated.TickAsync(710);
            Assert.Equal("jebediah*,valentina", Outside(home));

            seated.Game.ActiveNow = Lander;
            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Valentina, Lander));
            seated.Game.OutsideOnRails = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            await seated.TickAsync(720);
            Assert.Equal("jebediah,valentina*", Outside(home));
        }

        [Fact]
        public async Task SeeingACraftSaysNothingOfItsSpacewalkAndItsCatalogEntryNeverCarriesOne()
        {
            await using var seated = await StartAsync(new ScriptedContactGame { ActiveNow = Relay, RelaySeenFromHomeSeconds = 100.0 });
            var home = await seated.SitAtAsync(Home);
            await seated.TickAsync(WarmUp);
            var before = home.Vessel(Relay)!.Value.GetProperty("orbit").GetProperty("sma").GetDouble();

            seated.Game.BurnRelay(T0);
            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            await seated.TickAsync(T0, T0 + 2, T0 + 103, T0 + 104, T0 + 105);
            Assert.NotEqual(before, home.Vessel(Relay)!.Value.GetProperty("orbit").GetProperty("sma").GetDouble());
            Reckoned.True(Outside(home) == "", "home learned of a spacewalk by looking at the craft");

            await seated.TickAsync(T0 + 603, T0 + 604, T0 + 605);
            Assert.Equal("jebediah*", Outside(home));
            Assert.DoesNotContain(Jebediah, home.Latest(SystemViewProvider.CatalogTopic)!);
        }

        [Fact]
        public async Task ACaptureThatCannotReadWhoIsOutsideLeavesTheCentreWithWhatItLastHeard()
        {
            await using var seated = await StartAsync();
            var home = await seated.SitAtAsync(Home);
            seated.Game.Outside = Listing(ScriptedContactGame.Kerbal(Valentina, Lander));
            await seated.TickAsync(WarmUp);
            Assert.Equal("valentina*", Outside(home));

            seated.Game.Outside = null;
            seated.Game.RelayCrew = 1;
            await seated.TickAsync(T0, T0 + 2, T0 + 310, T0 + 312, T0 + 314);
            Assert.Equal("valentina*", Outside(home));

            var late = await seated.SitAtAsync(Home);
            await seated.TickAsync(T0 + 320);
            Assert.Equal("valentina*", Outside(late));
        }

        [Fact]
        public async Task ACentreThatHasHeardFromNoCraftIsToldNothingRatherThanThatNobodyIsOutside()
        {
            var game = new ScriptedContactGame { ActiveNow = Relay, ActiveDestroyed = true };
            game.Outside = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            await using var seated = await StartAsync(game);
            var home = await seated.SitAtAsync(Home);

            await seated.TickAsync(1, 2, 300, 590);
            Assert.Null(Outside(home));

            await seated.TickAsync(604, 606, 608);
            Assert.Equal("jebediah*", Outside(home));
        }

        [Fact]
        public async Task ALoadGivesACentreBackTheSpacewalksItHadHeardOfAndNoLaterOnes()
        {
            await using var seated = await StartAsync();
            var home = await seated.SitAtAsync(Home);
            seated.Game.OutsideOnRails = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay));
            await seated.TickAsync(WarmUp);
            seated.Game.OutsideOnRails = Listing(ScriptedContactGame.Kerbal(Jebediah, Relay), ScriptedContactGame.Kerbal(Valentina, Relay));
            await seated.TickAsync(T0, T0 + 2);

            var saved = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(seated.World.Engine.HeardSnapshotNow()!));
            seated.World.Engine.NoteGameLoaded(new DeliverySnapshot(), saved);
            await seated.TickAsync(T0 + 3, T0 + 4, T0 + 6);

            Assert.Equal("jebediah", Outside(home));
        }
    }
}
