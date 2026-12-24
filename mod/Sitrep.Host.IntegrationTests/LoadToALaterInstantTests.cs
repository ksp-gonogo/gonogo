using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Core.StoreAndForward;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A load to a later instant moves the game's clock past everything still
    /// crossing from the craft. Those readings belong to a timeline that is gone,
    /// so none of them may arrive.
    /// </summary>
    public class LoadToALaterInstantTests
    {
        private const double Delay = 60;
        private const double LoadedUt = 21_827_044;

        private static async Task<ReckonedVantageWorld> InFlightAsync()
        {
            var world = await ReckonedVantageWorld.StartAsync(new ScriptedContactGame { ActiveSeconds = Delay }, watchTelemetry: true);
            world.Engine.NoteSaved(new DeliverySnapshot(), null, 1, token: "own");
            Tick(world, 1, 2, 100, 110, 120, 130);
            await world.SettleAsync();
            Assert.Equal(2, world.Far.Telemetry.Max(t => t.ValidAt));
            return world;
        }

        private static void Tick(ReckonedVantageWorld world, params double[] uts)
        {
            foreach (var ut in uts)
            {
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }
        }

        private static void Load(ReckonedVantageWorld world, string token) =>
            world.Engine.NoteGameLoaded(new DeliverySnapshot(), null, 1, token: token);

        private static void NothingInFlightArrived(ReckonedVantageWorld world)
        {
            Assert.DoesNotContain(world.Far.Telemetry, t => t.ValidAt >= 100 && t.ValidAt < LoadedUt);
            Assert.DoesNotContain(world.Home.Telemetry, t => t.ValidAt >= 100 && t.ValidAt < LoadedUt);
        }

        private static async Task TheLoadedWorldArrivesOneDelayLater(ReckonedVantageWorld world)
        {
            Tick(world, LoadedUt + 1, LoadedUt + Delay - 1);
            await world.SettleAsync();
            Assert.DoesNotContain(world.Far.Telemetry, t => t.ValidAt >= LoadedUt);
            world.Engine.AdvanceDue(LoadedUt + Delay + 1);
            Tick(world, LoadedUt + Delay + 2);
            await world.SettleAsync();
            Assert.Contains(world.Far.Telemetry, t => t.ValidAt == LoadedUt + 1 && t.DeliveredAt == LoadedUt + Delay + 1);
            NothingInFlightArrived(world);
        }

        /// <summary>The first frame of the loaded world offers its clock to the engine before it takes a sample.</summary>
        [Theory]
        [InlineData("own")]
        [InlineData("another-save")]
        public async Task NothingInFlightArrivesWhenTheLoadedClockIsOfferedBeforeTheFirstTick(string token)
        {
            await using var world = await InFlightAsync();
            world.Engine.NoteLoadStarted();
            world.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
            Load(world, token);
            world.Engine.AdvanceDue(LoadedUt);
            Tick(world, LoadedUt);
            world.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
            await world.SettleAsync();
            NothingInFlightArrived(world);
            await TheLoadedWorldArrivesOneDelayLater(world);
        }

        /// <summary>The loaded clock can show before the loaded save has reached the engine.</summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task NothingInFlightArrivesWhileTheLoadedSaveIsAwaited(bool ticked)
        {
            await using var world = await InFlightAsync();
            var epochsBefore = world.Engine.TimelineResetsForTests;
            world.Engine.NoteLoadStarted();
            world.Engine.SetGameState(GamePhase.Loading, "FLIGHT");
            world.Engine.AdvanceDue(LoadedUt);
            if (ticked)
            {
                Tick(world, LoadedUt);
            }
            await world.SettleAsync();
            NothingInFlightArrived(world);
            Assert.DoesNotContain(world.Far.LinkReports, r => r.ValidAt >= LoadedUt);
            Assert.Equal(epochsBefore, world.Engine.TimelineResetsForTests);

            Load(world, "own");
            world.Engine.AdvanceDue(LoadedUt);
            Tick(world, LoadedUt);
            world.Engine.SetGameState(GamePhase.Ready, "FLIGHT");
            await world.SettleAsync();
            NothingInFlightArrived(world);
            Assert.Equal(epochsBefore + 1, world.Engine.TimelineResetsForTests);
            await TheLoadedWorldArrivesOneDelayLater(world);
        }

        /// <summary>A scene that hands over no save starts no timeline when the clock went on, so what was crossing still arrives.</summary>
        [Fact]
        public async Task WhatWasInFlightArrivesWhenTheMarkIsAbandonedWithTheClockGoingOn()
        {
            await using var world = await InFlightAsync();
            world.Engine.NoteLoadStarted();
            world.Engine.SetGameState(GamePhase.Loading, "EDITOR");
            world.Engine.AdvanceDue(165);
            await world.SettleAsync();
            Assert.DoesNotContain(world.Far.Telemetry, t => t.ValidAt >= 100);

            world.Engine.NoteLoadAbandoned();
            world.Engine.SetGameState(GamePhase.Ready, "EDITOR");
            world.Engine.AdvanceDue(165);
            Tick(world, 165);
            await world.SettleAsync();
            Assert.Contains(world.Far.Telemetry, t => t.ValidAt == 100 && t.DeliveredAt == 160);
        }
    }
}
