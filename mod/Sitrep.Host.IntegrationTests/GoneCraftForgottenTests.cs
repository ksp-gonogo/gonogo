using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A command centre's record of a craft does not outlive the craft where no
    /// word of its end can put it right: one it holds with no place to carry
    /// forward, one a load took away, and one whose persistent id a craft in the
    /// game has since been given.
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
        private static async Task<ReckonedVantageWorld> RelayOutOfContactAsync(bool inTheAir)
        {
            var game = new ScriptedContactGame { RelayCapability = inTheAir ? InTheAir : null };
            var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1.0, 2.0, 700.0, 702.0);
            game.RelayConnected = false;
            Ticks(world, 1000.0, 1002.0, 1700.0, 1702.0);
            Assert.Equal(inTheAir ? CraftKnowledgeState.Held : CraftKnowledgeState.Modelled, StateAt(world, Home, 1702.0));
            return world;
        }

        [Theory]
        [InlineData(CraftEnd.Destroyed)]
        [InlineData(CraftEnd.Recovered)]
        [InlineData(CraftEnd.Terminated)]
        public async Task ACraftThatEndsWhileACentreHoldsItIsForgottenThere(CraftEnd end)
        {
            await using var world = await RelayOutOfContactAsync(inTheAir: true);

            world.Game.DestroyRelay(end);
            Ticks(world, 1800.0, 1802.0);

            Assert.Equal(CraftKnowledgeState.Unknown, StateAt(world, Home, 1802.0));
            Assert.Equal(CraftKnowledgeState.Unknown, StateAt(world, Far, 1802.0));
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

        /// <summary>
        /// A craft relaunched from the same file is given the persistent id of the
        /// flight before. A centre that knows the new one, and that no word of
        /// the end of the one before is on its way to, has no second record
        /// under that id.
        /// </summary>
        [Fact]
        public async Task ACraftGivenAGoneCraftsPersistentIdReplacesItsRecord()
        {
            var game = new ScriptedContactGame { TracksBySight = false };
            game.PersistentIds[Relay] = 7u;
            game.PersistentIds[ScriptedContactGame.ActiveGuid] = 8u;
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1.0, 2.0, 700.0, 702.0);
            game.RelayConnected = false;
            Ticks(world, 1000.0, 1002.0, 1700.0, 1702.0);
            game.DestroyRelay();
            Ticks(world, 1800.0, 1802.0);
            Assert.Equal(CraftKnowledgeState.Modelled, StateAt(world, Home, 1802.0));

            game.PersistentIds[ScriptedContactGame.ActiveGuid] = 7u;
            Ticks(world, 1900.0, 1902.0);

            Assert.Equal(CraftKnowledgeState.Unknown, StateAt(world, Home, 1902.0));
            Assert.False(Records(world, Home));
        }

        /// <summary>The ids are saved with what was heard, so a record a save carried is still replaced.</summary>
        [Fact]
        public async Task ARecordASaveCarriedIsReplacedByTheCraftThatHasItsPersistentIdNow()
        {
            var game = new ScriptedContactGame();
            game.PersistentIds[Relay] = 7u;
            await using var world = await ReckonedVantageWorld.StartAsync(game);
            Ticks(world, 1.0, 2.0, 700.0, 702.0);
            var saved = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!));

            game.PersistentIds.Remove(Relay);
            game.PersistentIds[ScriptedContactGame.ActiveGuid] = 7u;
            game.DestroyRelay(how: null);
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), saved);
            Ticks(world, 703.0, 704.0, 705.0);

            Assert.False(Records(world, Home));
        }
    }
}
