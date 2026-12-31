using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft destroyed with no route to a command centre, in reach of another
    /// craft that has one later. That craft carries its end home as it carries
    /// the news of the crash, and home lists it destroyed when it arrives.
    ///
    /// <para>The craft loses its route at 50, is destroyed at 101, and the other has a link home, five seconds long, from 300.</para>
    /// </summary>
    public class CraftEndByRelayTests
    {
        private const string Home = ScriptedContactGame.Far;
        private const double HomeLinkUt = 300.0;
        private const double HomeLightSeconds = 5.0;

        /// <summary>When the word of its end reaches the craft that carries it.</summary>
        private const double CarriedUt = 106.0;
        private const string Token = "own-save";

        private static ContactPlan PlanWith(bool inReach, bool flown, double homeLinkUt)
        {
            var pairs = new List<PairPlan> { Contact(flown ? ScriptedContactGame.Relay : ScriptedContactGame.Active, Home, homeLinkUt, null, HomeLightSeconds) };
            if (inReach)
            {
                pairs.Add(Contact(ScriptedContactGame.Relay, ScriptedContactGame.Active, 60.0, 200.0, 5.0));
            }
            return new ContactPlan(0.0, 100_000.0, 1000.0, pairs, 0, 0);
        }

        private static PairPlan Contact(string a, string b, double open, double? close, double light) =>
            new PairPlan(
                a, b, 100_000.0, new[] { new ContactWindow(open, close) }, 0.0, 1000.0,
                Enumerable.Repeat(light / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight, 101).ToArray());

        private static async Task<ReckonedVantageWorld> StartAsync(bool inReach, bool flown = false, bool alreadyGone = false, double homeLinkUt = HomeLinkUt)
        {
            var game = new ScriptedContactGame { RelayFromHomeSeconds = 10, RelayFromFarSeconds = flown ? HomeLightSeconds : 10, ActiveSeconds = 10, TracksBySight = false, ActiveLinkedAlongsideHome = new[] { Home } };
            if (alreadyGone)
            {
                if (flown)
                {
                    game.ActiveDestroyed = true;
                }
                else
                {
                    game.DestroyRelay(how: null);
                }
            }
            var world = await ReckonedVantageWorld.StartAsync(game);
            var plan = PlanWith(inReach, flown, homeLinkUt);
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            return world;
        }

        private static void Destroy(ScriptedContactGame game, bool flown)
        {
            if (!flown)
            {
                if (game.RelayExists)
                {
                    game.DestroyRelay();
                }
                return;
            }
            if (!game.ActiveDestroyed)
            {
                game.ActiveEnd = CraftEnd.Destroyed;
                game.ActiveDestroyed = true;
            }
        }

        private static void Step(ReckonedVantageWorld world, double ut, bool inReach, bool lives = false, bool flown = false, double homeLinkUt = HomeLinkUt)
        {
            var game = world.Game;
            var gone = ut > 100.0 && !lives;
            var carrierHome = ut < 50.0 || ut >= homeLinkUt;
            if (gone)
            {
                Destroy(game, flown);
            }
            var flownHome = flown ? ut < 50.0 : carrierHome;
            game.RelayConnected = flown ? carrierHome : ut < 50.0;
            game.ActiveConnected = flownHome;
            game.ActiveLinkedToHomeSeconds = flownHome ? HomeLightSeconds : (double?)null;
            game.ActiveLinkedToRelaySeconds = inReach && !gone && ut >= 60.0 ? 5.0 : (double?)null;
            world.Tick(ut);
        }

        private static void Fly(ReckonedVantageWorld world, double from, double until, bool inReach = true, bool lives = false, bool flown = false, double homeLinkUt = HomeLinkUt)
        {
            for (var ut = from; ut <= until; ut += 1.0)
            {
                Step(world, ut, inReach, lives, flown, homeLinkUt);
            }
        }

        /// <summary>How and when home's list says the craft ended, as of now, or null while it says neither. The craft has to be on the list.</summary>
        private static async Task<(CatalogEnd Kind, double Ut)?> EndAtHomeAsync(ReckonedVantageWorld world, double ut, bool lives = false, bool flown = false, double homeLinkUt = HomeLinkUt)
        {
            var (client, view) = await world.SitDownAtAsync(Home, SystemViewProvider.CatalogTopic);
            await using var seated = client;
            Step(world, ut, inReach: true, lives, flown, homeLinkUt);
            await world.SettleAsync(client, view);
            var row = view.Vessel(flown ? ScriptedContactGame.ActiveGuid : ScriptedContactGame.RelayGuid);
            Assert.True(row != null, "home's list does not have the craft at " + ut);
            var kind = row!.Value.GetProperty("endKind");
            return kind.ValueKind == JsonValueKind.Null ? null : ((CatalogEnd)kind.GetInt32(), row.Value.GetProperty("endedUt").GetDouble());
        }

        /// <summary>Flies on from <paramref name="from"/> and holds home to learning of the end when the word lands, and no sooner.</summary>
        private static async Task HomeLearnsWhenItLandsAsync(ReckonedVantageWorld world, double from, bool flown = false, double homeLinkUt = HomeLinkUt)
        {
            var landsUt = Math.Max(homeLinkUt, CarriedUt) + HomeLightSeconds;
            Fly(world, from, landsUt - 2.0, flown: flown, homeLinkUt: homeLinkUt);
            Assert.Null(await EndAtHomeAsync(world, landsUt - 1.0, flown: flown, homeLinkUt: homeLinkUt));
            Fly(world, landsUt, landsUt + 2.0, flown: flown, homeLinkUt: homeLinkUt);
            Assert.Equal((CatalogEnd.Destroyed, 101.0), await EndAtHomeAsync(world, landsUt + 3.0, flown: flown, homeLinkUt: homeLinkUt));
        }

        private static (DeliverySnapshot Delivery, HeardSnapshot Heard) Save(ReckonedVantageWorld world, double ut)
        {
            var delivery = DeliverySnapshotCodec.Decode(DeliverySnapshotCodec.Encode(world.Engine.DeliverySnapshotNow()))!;
            var heard = HeardSnapshotCodec.Decode(HeardSnapshotCodec.Encode(world.Engine.HeardSnapshotNow()!))!;
            world.Engine.NoteSaved(delivery, heard, ut, token: Token);
            return (delivery, heard);
        }

        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task HomeListsItDestroyedWhenTheRelayDeliversTheWord(bool flown)
        {
            await using var world = await StartAsync(inReach: true, flown);

            await HomeLearnsWhenItLandsAsync(world, 1.0, flown);
        }

        /// <summary>What is held for a gone craft is let go of a while after it went. Whenever that falls, the word still in flight reaches home.</summary>
        [Fact]
        public async Task HomeLearnsWheneverTheRelayGetsItsLink()
        {
            foreach (var homeLinkUt in Enumerable.Range(102, 20).Select(ut => (double)ut))
            {
                await using var world = await StartAsync(inReach: true, homeLinkUt: homeLinkUt);

                await HomeLearnsWhenItLandsAsync(world, 1.0, homeLinkUt: homeLinkUt);
            }
        }

        [Fact]
        public async Task WhatIsHeldForItIsLetGoOfOnceAndOnlyAfterTheWordHasLanded()
        {
            await using var world = await StartAsync(inReach: true);
            var released = 0;
            world.Engine.OnCraftReleased(vesselId => released += vesselId == ScriptedContactGame.RelayGuid ? 1 : 0);

            Fly(world, 1.0, HomeLinkUt + HomeLightSeconds);
            Assert.Equal(0, released);

            Fly(world, HomeLinkUt + HomeLightSeconds + 1.0, 600.0);
            Assert.Equal(1, released);
        }

        [Fact]
        public async Task WithNothingInReachHomeIsNeverTold()
        {
            await using var world = await StartAsync(inReach: false);

            Fly(world, 1.0, 600.0, inReach: false);

            Assert.Null(await EndAtHomeAsync(world, 601.0));
        }

        [Theory]
        [InlineData(true, 102.0, false)]
        [InlineData(true, 150.0, false)]
        [InlineData(true, 305.0, false)]
        [InlineData(false, 102.0, false)]
        [InlineData(false, 150.0, false)]
        [InlineData(false, 305.0, false)]
        [InlineData(true, 102.0, true)]
        [InlineData(true, 150.0, true)]
        [InlineData(true, 305.0, true)]
        [InlineData(false, 102.0, true)]
        [InlineData(false, 150.0, true)]
        [InlineData(false, 305.0, true)]
        public async Task ASaveWhileTheWordWaitsAtTheRelayStillBringsItHome(bool restart, double saveAt, bool flown)
        {
            await using var before = await StartAsync(inReach: true, flown);
            Fly(before, 1.0, saveAt, flown: flown);
            var (delivery, heard) = Save(before, saveAt);
            await using var fresh = await StartAsync(inReach: true, flown, alreadyGone: true);
            var world = restart ? fresh : before;
            if (!restart)
            {
                world.Engine.NoteLoadStarted();
            }

            world.Engine.NoteGameLoaded(delivery, heard, saveAt, token: Token);

            await HomeLearnsWhenItLandsAsync(world, saveAt, flown);
        }

        [Fact]
        public async Task ALoadToBeforeTheWordArrivedSendsItAgain()
        {
            await using var world = await StartAsync(inReach: true);
            Fly(world, 1.0, 150.0);
            var (delivery, heard) = Save(world, 150.0);
            Fly(world, 151.0, 400.0);

            world.Engine.NoteLoadStarted();
            world.Engine.NoteGameLoaded(delivery, heard, 150.0, token: Token);

            await HomeLearnsWhenItLandsAsync(world, 150.0);
        }

        [Fact]
        public async Task ALoadToBeforeItsDestructionMeansItNeverHappened()
        {
            await using var world = await StartAsync(inReach: true);
            Fly(world, 1.0, 90.0);
            var (delivery, heard) = Save(world, 90.0);
            Fly(world, 91.0, 150.0);

            world.Engine.NoteLoadStarted();
            world.Game.LaunchRelay();
            world.Engine.NoteGameLoaded(delivery, heard, 90.0, token: Token);
            Fly(world, 90.0, 600.0, lives: true);

            Assert.Null(await EndAtHomeAsync(world, 601.0, lives: true));
        }
    }
}
