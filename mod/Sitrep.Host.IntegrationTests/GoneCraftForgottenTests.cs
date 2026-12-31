using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// Which craft leave a command centre's records with no word from the craft:
    /// one the player recovered or ended, one that joined a craft the centre has
    /// heard of since, and one a load took away. One that was destroyed stays as
    /// the centre last knew it.
    ///
    /// <para>The relay is ten light-minutes from the home centre and five from the far one.</para>
    /// </summary>
    public class GoneCraftForgottenTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Relay = ScriptedContactGame.RelayGuid;

        private static readonly CraftCapability InTheAir = new CraftCapability(null, null, 200.0, false);

        private static CraftKnowledgeState StateAt(ReckonedVantageWorld world, string centre, double ut) =>
            world.Uplink.Knowledge.KnowledgeAt(centre, Relay, ut).State;

        private static bool Records(ReckonedVantageWorld world, string centre) =>
            world.Engine.HeardSnapshotNow()!.Centres.Single(c => c.Centre == centre).States.Any(s => s.Id == ScriptedContactGame.Relay);

        private static void Ticks(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                world.Tick(ut);
            }
        }

        /// <summary>Home hears the relay, then loses its link: every centre is left holding it, or modelling it where <paramref name="inTheAir"/> is false.</summary>
        private static async Task<ReckonedVantageWorld> RelayOutOfContactAsync(bool inTheAir, bool tracked = true)
        {
            var game = new ScriptedContactGame { RelayCapability = inTheAir ? InTheAir : null, TracksBySight = tracked };
            var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1.0, 2.0, 700.0, 702.0);
            game.RelayConnected = false;
            Ticks(world, 1000.0, 1002.0, 1700.0, 1702.0);
            Assert.Equal(inTheAir ? CraftKnowledgeState.Held : CraftKnowledgeState.Modelled, StateAt(world, Home, 1702.0));
            return world;
        }

        [Theory]
        [InlineData(CraftEnd.Recovered, true)]
        [InlineData(CraftEnd.Recovered, false)]
        [InlineData(CraftEnd.Terminated, true)]
        [InlineData(CraftEnd.Terminated, false)]
        public async Task ACraftThePlayerEndsOutOfContactAndSightIsForgotten(CraftEnd end, bool inTheAir)
        {
            await using var world = await RelayOutOfContactAsync(inTheAir, tracked: false);

            world.Game.DestroyRelay(end);
            Ticks(world, 1800.0, 1802.0);

            Assert.Equal(CraftKnowledgeState.Unknown, StateAt(world, Home, 1802.0));
            Assert.Equal(CraftKnowledgeState.Unknown, StateAt(world, Far, 1802.0));
        }

        /// <summary>The game goes on listing the craft being flown until the scene changes, after it has said the craft was recovered.</summary>
        [Fact]
        public async Task ACraftRecoveredWhileTheGameStillListsItIsForgotten()
        {
            await using var world = await RelayOutOfContactAsync(inTheAir: true, tracked: false);

            world.Game.RelayWreckListed = true;
            world.Game.DestroyRelay(CraftEnd.Recovered);
            Ticks(world, 1800.0, 1802.0);
            world.Game.RelayWreckListed = false;
            Ticks(world, 1810.0, 1812.0);

            Assert.False(Records(world, Home));
        }

        /// <summary>No centre can know it is gone, so each goes on holding it where it last was.</summary>
        [Fact]
        public async Task ACraftDestroyedWhileACentreHoldsItIsKeptThere()
        {
            await using var world = await RelayOutOfContactAsync(inTheAir: true, tracked: false);

            world.Game.DestroyRelay();
            Ticks(world, 1800.0, 1802.0);

            Assert.Equal(CraftKnowledgeState.Held, StateAt(world, Home, 1802.0));
            Assert.Equal(CraftKnowledgeState.Held, StateAt(world, Far, 1802.0));
        }

        /// <summary>
        /// The two dock out of contact and sight, so nothing says so until the craft they
        /// became is heard. The far station hears it five minutes after the link
        /// is back, and the home centre ten.
        /// </summary>
        [Theory]
        [InlineData(true, false)]
        [InlineData(false, false)]
        [InlineData(true, true)]
        [InlineData(false, true)]
        public async Task ACraftThatDockedOutOfContactLeavesWhenTheCraftItJoinedIsHeard(bool inTheAir, bool loadBetween)
        {
            await using var world = await RelayOutOfContactAsync(inTheAir, tracked: false);
            world.Game.ActiveConnected = false;
            Ticks(world, 1750.0, 1752.0, 2400.0, 2402.0);

            world.Game.DestroyRelay(CraftEnd.Absorbed);
            world.Game.RelayJoined = ScriptedContactGame.ActiveGuid;
            Ticks(world, 2500.0, 2502.0);
            if (loadBetween)
            {
                var saved = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!));
                world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved, 2502.0);
            }
            Ticks(world, 2503.0, 3300.0, 3302.0);
            Assert.True(Records(world, Home));
            Assert.True(Records(world, Far));

            world.Game.ActiveConnected = true;
            Ticks(world, 3400.0, 3402.0, 4100.0, 4102.0);

            Assert.False(Records(world, Home));
            Assert.False(Records(world, Far));
        }

        [Fact]
        public async Task ACraftACentreIsModellingIsKeptThereUntilWordOfItsEnd()
        {
            await using var world = await RelayOutOfContactAsync(inTheAir: false);

            world.Game.DestroyRelay();
            Ticks(world, 1800.0, 1802.0);

            Assert.Equal(CraftKnowledgeState.Modelled, StateAt(world, Home, 1802.0));
        }

        /// <summary>
        /// A revert turns the clock back while the scene is still loading, and the
        /// first look after the save arrives cannot read the craft either.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ARevertThatDropsACraftLeavesNoRecordOfIt(bool inTheAir)
        {
            var game = new ScriptedContactGame { RelayCapability = inTheAir ? InTheAir : null };
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1.0, 2.0);
            var beforeLaunch = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!));
            Ticks(world, 700.0, 702.0);
            game.RelayConnected = false;
            Ticks(world, 1000.0, 1700.0, 1702.0);
            Assert.True(Records(world, Home));

            world.Engine.NoteLoadStarted();
            game.ListNotStanding = true;
            game.DestroyRelay(how: null);
            Ticks(world, 3.0);
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), beforeLaunch, savedUt: 2.0);
            Ticks(world, 4.0, 5.0);
            game.ListNotStanding = false;
            Ticks(world, 6.0, 7.0);

            Assert.False(Records(world, Home));
            Assert.Equal(CraftKnowledgeState.Unknown, StateAt(world, Home, 7.0));
        }
    }
}
