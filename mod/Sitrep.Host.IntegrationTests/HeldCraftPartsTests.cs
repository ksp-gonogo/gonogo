using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.Tests;
using Sitrep.Propagation.Contacts;
using Xunit;
using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft's part list, the largest reading there is, held while the craft has
    /// no link and handed over when it has one again.
    /// </summary>
    public class HeldCraftPartsTests
    {
        private const string Parts = VesselPartsViewProvider.PartsTopic;
        private const double DarkFrom = 20;

        /// <summary>A link that returns this late finds more held than one opening burst can send.</summary>
        private const double LongDarkUntil = 220;

        private static string PayloadOf(string frame)
        {
            using var doc = JsonDocument.Parse(frame);
            return doc.RootElement.GetProperty("payload").GetRawText();
        }

        [Fact]
        public async Task WhatIsHandedOverToEachCentreIsByteForByteWhatWasRead()
        {
            var craft = new PartsUplink();
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false };
            await using var world = await StartInTheDarkAsync(game, craft);
            var home = await world.SitDownAtAsync(ScriptedContactGame.Home, Parts);
            var far = await world.SitDownAtAsync(ScriptedContactGame.Far, Parts);
            Link(game);

            HandOver(world, LongDarkUntil);

            foreach (var screen in new[] { home, far })
            {
                await ReadTheHandOverAsync(screen.Client, craft);
            }
        }

        private static async Task ReadTheHandOverAsync(TestClient screen, PartsUplink craft)
        {
            var handedOver = 0;
            while (handedOver < LongDarkUntil - DarkFrom - 5)
            {
                var frame = await screen.ReceiveAsync(TestBudgets.Op);
                using var doc = JsonDocument.Parse(frame);
                var root = doc.RootElement;
                if (root.GetProperty("type").GetString() != "stream-data" || root.GetProperty("topic").GetString() != Parts)
                {
                    continue;
                }
                var meta = root.GetProperty("meta");
                if ((Staleness)meta.GetProperty("staleness").GetInt32() != Staleness.Recorded)
                {
                    continue;
                }
                Assert.Equal(craft.Read[meta.GetProperty("validAt").GetDouble()], PayloadOf(frame));
                handedOver++;
            }
        }

        /// <summary>
        /// Once a long hand-over is down to its steady pace, two centres are handed the
        /// same samples in the same releases, so each sample is unpacked for the first
        /// and read again by the second. The opening burst goes to each centre as its
        /// span lands, and is unpacked for each.
        /// </summary>
        [Fact]
        public async Task ASampleReleasedToTwoCentresTogetherIsUnpackedOnce()
        {
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false };
            await using var world = await StartInTheDarkAsync(game);
            Link(game);

            HandOver(world, LongDarkUntil);

            const int held = (int)(LongDarkUntil - DarkFrom);
            const int burst = 80;
            Assert.InRange(world.Engine.UnpackedForTests, held, held + burst);
        }

        /// <summary>A craft's end outranks the readings of an earlier blackout that are still being handed over when it is heard.</summary>
        [Fact]
        public async Task AScreenOpenedAfterACraftsEndIsHeardIsNotHandedItsOlderRecording()
        {
            const double delay = 60.0;
            var game = new ScriptedContactGame { ActiveSeconds = delay, RelayConnected = false, FarLinkedToRelay = false };
            await using var world = await ReckonedVantageWorld.StartAsync(
                game, watchTelemetry: true, beforeStart: e => e.RegisterUplink(new PartsUplink { EndsWithCraft = true }));
            var meters = delay / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
            var home = new PairPlan(
                ScriptedContactGame.Active, ScriptedContactGame.Home, 100_000.0,
                new[] { new ContactWindow(0.0, DarkFrom), new ContactWindow(LongDarkUntil, null) },
                0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray());
            var plan = new ContactPlan(0.0, 100_000.0, 1000.0, new List<PairPlan> { home }, 0, 0);
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            var (watching, _) = await world.SitDownAtAsync(ScriptedContactGame.Home, Parts);
            await using var first = watching;
            for (var ut = 1.0; ut < LongDarkUntil; ut++)
            {
                game.ActiveConnected = ut < DarkFrom;
                world.Tick(ut);
            }
            game.ActiveConnected = true;
            game.ActiveLinkedToHomeSeconds = delay;
            var ended = LongDarkUntil + 20.0;
            for (var ut = LongDarkUntil; ut <= ended; ut++)
            {
                world.Tick(ut);
            }
            game.ActiveDestroyed = true;
            for (var ut = ended + 1.0; ut <= ended + delay + 10.0; ut++)
            {
                world.Tick(ut);
            }

            var (late, view) = await world.SitDownAtAsync(ScriptedContactGame.Home, Parts);
            await using var second = late;
            await ReckonedVantageWorld.SettleAsync(late, view);

            Assert.Equal("null", view.Latest(Parts));
        }

        public enum Ending
        {
            CentreGone,
            Quickload,
            CraftLost,
        }

        /// <summary>Whatever ends in the middle of a hand-over, what the recorder counts stays what is really held, and none of it is left when the hand-over is over.</summary>
        [Theory]
        [InlineData(Ending.CentreGone)]
        [InlineData(Ending.Quickload)]
        [InlineData(Ending.CraftLost)]
        public async Task NothingStaysHeldWhenAHandOverIsCutShort(Ending ending)
        {
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false, RelayIsEngineCentre = true, ActiveFromRelaySeconds = 1 };
            await using var world = await StartInTheDarkAsync(game);

            Link(game);
            game.ActiveLinkedToRelaySeconds = 1.0;
            var ut = LongDarkUntil;
            for (; ut < LongDarkUntil + 5; ut++)
            {
                world.Tick(ut);
            }
            Assert.NotEmpty(world.Engine.ArrivedForTests(ScriptedContactGame.Home));
            Assert.NotEmpty(world.Engine.ArrivedForTests(ScriptedContactGame.Relay));
            Assert.Equal(world.Engine.ReallyHeldBytesForTests, world.Engine.RecordedBytes);
            Assert.InRange(world.Engine.KeptUnpackedForTests, 1, 4);

            switch (ending)
            {
                case Ending.CentreGone:
                    game.DestroyRelay();
                    break;
                case Ending.Quickload:
                    ut = 5;
                    break;
                case Ending.CraftLost:
                    game.ActiveDestroyed = true;
                    break;
            }
            world.Tick(ut);
            Assert.Equal(world.Engine.ReallyHeldBytesForTests, world.Engine.RecordedBytes);
            if (ending == Ending.Quickload)
            {
                Assert.Empty(world.Engine.ArrivedForTests());
                Assert.Equal(0, world.Engine.KeptUnpackedForTests);
            }

            HandOver(world, ut + 1);

            Assert.DoesNotContain(world.Engine.HeldSpansForTests, span => span.Topic == Parts);
            Assert.Equal(world.Engine.ReallyHeldBytesForTests, world.Engine.RecordedBytes);
        }

        /// <summary>Runs the game on until everything that reached a centre has gone to its screens.</summary>
        private static void HandOver(ReckonedVantageWorld world, double fromUt)
        {
            for (var ut = fromUt; ut < fromUt + 5 || (ut < fromUt + 900 && world.Engine.ArrivedForTests().Any()); ut++)
            {
                world.Tick(ut);
            }
            Assert.Empty(world.Engine.ArrivedForTests());
            Assert.Equal(0, world.Engine.KeptUnpackedForTests);
        }

        private static void Link(ScriptedContactGame game)
        {
            game.ActiveConnected = true;
            game.ActiveLinkedToHomeSeconds = 1.0;
        }

        /// <summary>A craft whose part list a screen watches, out of contact from <see cref="DarkFrom"/> until the instant before <see cref="LongDarkUntil"/>.</summary>
        private static async Task<ReckonedVantageWorld> StartInTheDarkAsync(ScriptedContactGame game, PartsUplink? craft = null)
        {
            var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true, beforeStart: e => e.RegisterUplink(craft ?? new PartsUplink()));
            var plan = Plan();
            world.Engine.SetCentrePlans(_ => plan, () => 1);
            await world.SitDownAtAsync(ScriptedContactGame.Home, Parts);
            for (var ut = 1.0; ut < LongDarkUntil; ut++)
            {
                game.ActiveConnected = ut < DarkFrom;
                world.Tick(ut);
            }
            return world;
        }

        private static ContactPlan Plan()
        {
            const double horizon = 100_000.0;
            var meters = 1.0 / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
            var home = new PairPlan(
                ScriptedContactGame.Active, ScriptedContactGame.Home, horizon, new[] { new ContactWindow(LongDarkUntil, null) },
                0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray());
            return new ContactPlan(0.0, horizon, 1000.0, new List<PairPlan> { home }, 0, 0);
        }

        private sealed class PartsUplink : ISitrepUplink
        {
            private readonly RecordedCraftParts _craft = new RecordedCraftParts();

            /// <summary>The JSON of every reading taken, by the instant it was read at.</summary>
            public Dictionary<double, string> Read { get; } = new Dictionary<double, string>();

            public UplinkHealth Health() => UplinkHealth.Healthy;

            /// <summary>Whether the part list reads nothing once the snapshot holds no craft.</summary>
            public bool EndsWithCraft { get; set; }

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "held-parts",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete, Topic = Parts, Delivery = Delivery.LossyLatest, Recordable = true, Delay = DelayRole.Delayed,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    },
                },
            };

            public void Register(IUplinkHost host) => host.AddChannelSource(Parts, snapshot =>
            {
                if (snapshot == null || (EndsWithCraft && !snapshot.Values.ContainsKey("vessel")))
                {
                    return null;
                }
                var parts = _craft.At(snapshot.Ut);
                Read[snapshot.Ut] = PayloadOf(EnvelopeCodec.WriteStreamData(new StreamData<object?> { Topic = Parts, Payload = parts, Meta = new Meta() }));
                return parts;
            });
        }
    }
}
