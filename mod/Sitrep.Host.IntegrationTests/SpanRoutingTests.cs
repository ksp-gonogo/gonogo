using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Host;
using Sitrep.Host.Comms;
using Sitrep.Propagation.Contacts;
using Xunit;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// A craft's telemetry from while it had no path to a command centre is
    /// carried to each centre as it went: handed to a relay when the craft can
    /// reach one, held there until the relay's own link onward opens, received
    /// when it lands, and never delivered to a centre before it got there.
    /// </summary>
    public class SpanRoutingTests
    {
        private const string Home = ScriptedContactGame.Home;
        private const string Far = ScriptedContactGame.Far;
        private const string Active = ScriptedContactGame.Active;
        private const string Relay = ScriptedContactGame.Relay;

        /// <summary>The craft's window to the relay closes at 200, and a sample handed over in its last seconds lands after it does: what the relay carries is what was taken before this.</summary>
        private const double RelayCarriedBefore = 190;

        /// <summary>A plan the test writes: each pair's windows and the signal delay across it, in game seconds.</summary>
        private static ContactPlan Plan(params (string A, string B, double Open, double? Close, double Light)[] pairs)
        {
            const double horizon = 100_000.0;
            var plans = pairs.Select(p =>
            {
                var meters = p.Light / ScriptedContactGame.LightFactor * PairPlan.SpeedOfLight;
                return new PairPlan(
                    p.A, p.B, horizon, new[] { new ContactWindow(p.Open, p.Close) }, 0.0, 1000.0, Enumerable.Repeat(meters, 101).ToArray());
            }).ToList();
            return new ContactPlan(0.0, horizon, 1000.0, plans, 0, 0);
        }

        private static void Ticks(ReckonedVantageWorld world, double from, double to, Action<double>? each = null)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                each?.Invoke(ut);
                world.Game.ActiveValue = ut;
                world.Tick(ut);
            }
        }

        private static async Task<ReckonedVantageWorld> StartAsync(ScriptedContactGame game, ContactPlan plan, Func<ContactPlan?>? later = null)
        {
            var world = await ReckonedVantageWorld.StartAsync(game, watchTelemetry: true);
            world.Engine.SetCentrePlans(_ => later?.Invoke() ?? plan, () => later?.Invoke() == null ? 1 : 2);
            return world;
        }

        private static string Show(IEnumerable<(double Value, double ValidAt, double DeliveredAt, Staleness Staleness, double? GapSinceUt)> frames) =>
            string.Join(" ", frames.Select(f => f.Value + "@" + f.DeliveredAt + (f.Staleness == Staleness.Recorded ? "R" : "")));

        [Fact]
        public async Task ARecordingWaitsAtTheRelayAndReachesEachCentreWhenItsOwnLinkOpens()
        {
            var game = new ScriptedContactGame
            {
                RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false,
            };
            var plan = Plan(
                (Active, Relay, 60, 200, 5),
                (Relay, Home, 300, null, 10));
            await using var world = await StartAsync(game, plan);

            // Live until 50, then dark. The craft reaches the relay from 60 to 199.
            Ticks(world, 1, 449, ut =>
            {
                game.ActiveConnected = ut < 50;
                game.ActiveLinkedToRelaySeconds = ut >= 60 && ut < 200 ? 5.0 : (double?)null;
                game.RelayConnected = ut >= 300;
            });
            await world.SettleAsync();

            // Home has the recording the relay carried, whole, once, in order,
            // landed 10 s after the relay's link to it opened at 300.
            var recordedAtHome = world.Home.Telemetry.Where(f => f.Staleness == Staleness.Recorded).ToList();
            Assert.NotEmpty(recordedAtHome);
            Assert.All(recordedAtHome, f => Assert.Equal(310.0, f.DeliveredAt));
            Assert.Equal(
                Enumerable.Range(50, 140).Select(v => (double)v).ToArray(),
                recordedAtHome.Select(f => f.Value).OrderBy(v => v).Where(v => v < RelayCarriedBefore).ToArray());
            Assert.Equal(recordedAtHome.Select(f => f.ValidAt).OrderBy(v => v), recordedAtHome.Select(f => f.ValidAt));

            // Nothing of the dark stretch reached home before it could have.
            Assert.DoesNotContain(world.Home.Telemetry, f => f.Value >= 50 && f.DeliveredAt < 310.0);

            // The home centre, here the station the game marks home, hears through
            // every ground station, so it has the same recording when it lands at
            // the other one.
            var recordedAtHomeCentre = world.Far.Telemetry.Where(f => f.Staleness == Staleness.Recorded && f.Value < RelayCarriedBefore).ToList();
            Assert.All(recordedAtHomeCentre, f => Assert.Equal(310.0, f.DeliveredAt));
            Assert.Equal(Enumerable.Range(50, 140).Select(v => (double)v), recordedAtHomeCentre.Select(f => f.Value).OrderBy(v => v));
        }

        /// <summary>
        /// A craft with no way to a centre hands its recording over on every tick
        /// of a long warp. What waits at the craft stays one span for each topic
        /// and centre, so a tick late in the warp does no more work than one early
        /// in it, and the whole recording still arrives when the craft's link opens.
        /// </summary>
        [Fact]
        public async Task ALongWarpWithNoLinkLeavesTheCraftHoldingNoMoreSpansThanItHadAtTheStart()
        {
            const double step = 100.0;
            const double darkFrom = 1_000.0;
            const double linkedFrom = 61_000.0;
            var game = new ScriptedContactGame
            {
                RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false,
            };
            var plan = Plan((Active, Home, linkedFrom, null, 1));
            await using var world = await StartAsync(game, plan);

            void Warp(double from, double to)
            {
                for (var ut = from; ut <= to; ut += step)
                {
                    game.ActiveConnected = ut < darkFrom || ut >= linkedFrom;
                    game.ActiveLinkedToHomeSeconds = ut >= linkedFrom ? 1.0 : (double?)null;
                    game.ActiveValue = ut;
                    world.Tick(ut);
                }
            }

            Warp(step, 5_000.0);
            var early = world.Engine.SpansInTheNetwork;
            Warp(5_000.0 + step, linkedFrom - step);
            var late = world.Engine.SpansInTheNetwork;

            Assert.InRange(early, 1, 8);
            Assert.Equal(early, late);

            Warp(linkedFrom, linkedFrom + 2_000.0);
            await world.SettleAsync();

            var recorded = world.Home.Telemetry.Where(f => f.Staleness == Staleness.Recorded).ToList();
            var dark = Enumerable.Range(0, (int)((linkedFrom - darkFrom) / step)).Select(i => darkFrom + (i * step)).ToArray();
            Assert.Equal(dark, recorded.Select(f => f.Value).ToArray());
            Assert.All(recorded, f => Assert.True(f.DeliveredAt >= linkedFrom));

            // Only the fixture's other craft, which never gets a link, still holds its own.
            Assert.True(world.Engine.SpansInTheNetwork < early, "spans left: " + world.Engine.SpansInTheNetwork);
        }

        [Fact]
        public async Task AContactThatOpensWhileARelayHoldsASpanDeliversNewerDataFirstAndTheOlderSpanLater()
        {
            var game = new ScriptedContactGame
            {
                RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false,
            };
            var plan = Plan(
                (Active, Relay, 60, 200, 5),
                (Relay, Home, 400, null, 10));
            var withContact = Plan(
                (Active, Relay, 60, 200, 5),
                (Active, Home, 250, null, 1),
                (Relay, Home, 400, null, 10));
            var contactKnown = false;
            await using var world = await StartAsync(game, plan, () => contactKnown ? withContact : null);

            Ticks(world, 1, 449, ut =>
            {
                contactKnown = ut >= 250;
                game.ActiveConnected = ut < 50 || ut >= 250;
                game.ActiveLinkedToRelaySeconds = ut >= 60 && ut < 200 ? 5.0 : (double?)null;
                game.ActiveLinkedToHomeSeconds = ut >= 250 ? 1.0 : (double?)null;
                game.RelayConnected = ut >= 400;
            });
            await world.SettleAsync();

            var live = world.Home.Telemetry.Where(f => f.Staleness != Staleness.Recorded && f.Value >= 250).ToList();
            var direct = world.Home.Telemetry.Where(f => f.Staleness == Staleness.Recorded && f.DeliveredAt < 400).ToList();
            var late = world.Home.Telemetry.Where(f => f.Staleness == Staleness.Recorded && f.DeliveredAt >= 400).ToList();

            Assert.NotEmpty(live);
            Assert.True(live.Min(f => f.ValidAt) >= 250.0);

            // What the craft still held when its path home opened came straight
            // home, and what the relay held lands last, behind data already shown.
            Assert.All(direct, f => Assert.Equal(250.0, f.DeliveredAt));
            Assert.All(late, f => Assert.Equal(410.0, f.DeliveredAt));
            Assert.InRange(late.Count, 130, 150);
            Assert.Contains(live, f => f.DeliveredAt < 410.0 && f.ValidAt > late.Max(l => l.ValidAt));

            // Between them every sample from the first dark second to the contact
            // arrived once.
            Assert.Equal(
                Enumerable.Range(50, 200).Select(v => (double)v),
                direct.Concat(late).Select(f => f.Value).OrderBy(v => v));
            Assert.True(late.Min(f => f.DeliveredAt) > direct.Max(f => f.DeliveredAt));
        }

        /// <summary>
        /// A reading that stops changing while the craft is dark is handed to the
        /// network with the rest of the recording, so the craft holds nothing of
        /// it when its link returns. The centre still gets one
        /// <see cref="Staleness.Fresh"/> sample of it then, and does not read it
        /// as recorded until the reading next changes.
        /// </summary>
        [Fact]
        public async Task AReadingThatWentQuietAfterItsRecordingWasHandedOnIsSentFreshWhenTheLinkReturns()
        {
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false };
            var plan = Plan((Active, Home, 100, null, 1));
            await using var world = await StartAsync(game, plan);

            // Live until 50, dark until 100. The reading holds at 70 from then on, through the link's return.
            for (var ut = 1.0; ut <= 130.0; ut += 1.0)
            {
                game.ActiveConnected = ut < 50 || ut >= 100;
                game.ActiveLinkedToHomeSeconds = ut >= 100 ? 1.0 : (double?)null;
                game.ActiveValue = Math.Min(ut, 70.0);
                world.Tick(ut);
            }
            await world.SettleAsync();

            var held = world.Home.Telemetry.Where(f => f.Value == 70.0).ToList();
            Assert.Contains(held, f => f.Staleness == Staleness.Recorded);
            Assert.True(
                held.Any(f => f.Staleness == Staleness.Fresh && f.ValidAt >= 100.0),
                "home never heard the reading fresh after the link returned: " + Show(held));
        }

        [Fact]
        public async Task ARecordingThatOutgrowsTheBudgetWhileARelayHoldsItLosesTheOldestAndStatesTheHole()
        {
            var game = new ScriptedContactGame
            {
                RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false,
            };
            var plan = Plan(
                (Active, Relay, 60, 400, 5),
                (Relay, Home, 600, null, 10));
            await using var world = await StartAsync(game, plan);
            world.Engine.SetRecorderBudgetForTests(25_000);

            Ticks(world, 1, 699, ut =>
            {
                game.ActiveConnected = ut < 50;
                game.ActiveLinkedToRelaySeconds = ut >= 60 && ut < 400 ? 5.0 : (double?)null;
                game.RelayConnected = ut >= 600;
            });
            await world.SettleAsync();

            var recorded = world.Home.Telemetry.Where(f => f.Staleness == Staleness.Recorded).OrderBy(f => f.ValidAt).ToList();
            Assert.InRange(recorded.Count, 20, 300);
            Assert.Equal(49.0, recorded[0].GapSinceUt);
            Assert.All(recorded.Skip(1), f => Assert.Null(f.GapSinceUt));
            Assert.True(recorded[0].ValidAt > 50.0);
            Assert.Equal(recorded.Count, recorded.Select(f => f.Value).Distinct().Count());
            Assert.True(world.Engine.RecordedBytes <= 25_000);
        }

        /// <summary>A sample on its way to several centres is held once and dropped once, so what the budget counts stays what is really held.</summary>
        [Fact]
        public async Task ARecordingBoundForSeveralCentresIsCountedAsWhatIsReallyHeldAfterDroppingStarts()
        {
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false };
            await using var world = await StartAsync(game, Plan((Active, Home, 90_000, null, 1)));
            world.Engine.SetRecorderBudgetForTests(25_000);

            Ticks(world, 1, 899, ut => game.ActiveConnected = ut < 50);

            Assert.True(world.Engine.HeldSpansForTests.Select(span => span.Centre).Distinct().Count() > 1, "one centre alone cannot show a sample counted twice");
            Assert.True(world.Engine.HeldSpansForTests.Any(span => span.StartsAfterAHole), "nothing was dropped");
            Assert.Equal(world.Engine.ReallyHeldBytesForTests, world.Engine.RecordedBytes);
            Assert.InRange(world.Engine.RecordedBytes, 1, 25_000);
        }

        [Fact]
        public async Task ACraftLostWithItsRecordingAboardGivesBackOnlyWhatThatRecordingHeld()
        {
            var game = new ScriptedContactGame { ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false };
            await using var world = await StartAsync(game, Plan((Active, Home, 90_000, null, 1)));

            Ticks(world, 1, 299);
            Assert.True(world.Engine.HeldSpansForTests.Where(span => span.Craft == Relay).Select(span => span.Centre).Distinct().Count() > 1, "one centre alone cannot show a sample counted twice");

            game.DestroyRelay();
            Ticks(world, 300, 320);

            Assert.DoesNotContain(world.Engine.HeldSpansForTests, span => span.Craft == Relay);
            Assert.Equal(world.Engine.ReallyHeldBytesForTests, world.Engine.RecordedBytes);
        }

        /// <summary>
        /// The craft's link report describes the path as it is, so a copy held
        /// behind a recording would describe a path that no longer exists by the
        /// time it arrived. It stays exempt from holding: the loss reaches a centre
        /// one signal delay after it happens and the clear one signal delay after the
        /// path returns, whatever a relay is still holding, and nothing but the
        /// recorded telemetry arrives as a span.
        /// </summary>
        [Fact]
        public async Task TheLinkReportKeepsItsOwnLightTimeWhileARelayHoldsTheRecording()
        {
            var game = new ScriptedContactGame
            {
                RelayFromHomeSeconds = 10, RelayFromFarSeconds = 20, ActiveSeconds = 1, RelayConnected = false, FarLinkedToRelay = false,
            };
            var plan = Plan(
                (Active, Relay, 60, 200, 5),
                (Relay, Home, 400, null, 10));
            var withContact = Plan(
                (Active, Relay, 60, 200, 5),
                (Active, Home, 250, null, 1),
                (Relay, Home, 400, null, 10));
            var contactKnown = false;
            await using var world = await StartAsync(game, plan, () => contactKnown ? withContact : null);

            Ticks(world, 1, 449, ut =>
            {
                contactKnown = ut >= 250;
                game.ActiveConnected = ut < 50 || ut >= 250;
                game.ActiveLinkedToRelaySeconds = ut >= 60 && ut < 200 ? 5.0 : (double?)null;
                game.ActiveLinkedToHomeSeconds = ut >= 250 ? 1.0 : (double?)null;
                game.RelayConnected = ut >= 400;
            });
            await world.SettleAsync();

            var lost = world.Home.LinkReports.First(r => !r.Connected);
            var regained = world.Home.LinkReports.First(r => r.Connected && r.ValidAt >= 250.0);
            var received = string.Join(" ", world.Home.LinkReports.Select(r => (r.Connected ? "up@" : "down@") + r.ValidAt));
            Assert.True(lost.ValidAt >= 49.0 && lost.ValidAt <= 51.0, "the loss reached home as " + lost.ValidAt + ", reports received in order: " + received);
            Assert.All(world.Home.LinkReports, r => Assert.Equal(r.ValidAt + 1.0, r.DeliveredAt, precision: 3));
            Assert.Equal(lost.ValidAt + 1.0, lost.DeliveredAt, precision: 3);
            Assert.Equal(regained.ValidAt + 1.0, regained.DeliveredAt, precision: 3);
            Assert.True(regained.DeliveredAt < 260.0);

            // Held data is still on its way while the link reads as restored.
            Assert.Contains(world.Home.Telemetry, f => f.Staleness == Staleness.Recorded && f.DeliveredAt == 410.0);
            Assert.All(world.Home.LinkReports, r => Assert.NotEqual(Staleness.Recorded, r.Staleness));

            // Only the craft's own recording rides as a span; the link report and the
            // contact plan's addressed topics are timed as ever.
            Assert.DoesNotContain(ChannelEngine.ConnectivityMetaTopic, world.Home.RecordedTopics);
            foreach (var topic in new[]
            {
                ContactPlanSource.ContactsTopic, ContactPlanSource.RouteTopic, ContactPlanSource.PathTopic,
                ContactPlanSource.NetworkTopic, ContactPlanSource.CommandCentreTopic,
            })
            {
                Assert.DoesNotContain(topic, world.Home.RecordedTopics);
            }
        }

        /// <summary>
        /// What a video feed is timed and degraded by is never carried as a held
        /// span: a delay or a strength that arrived late would describe a path that
        /// has gone, and video is never held. Each of these is addressed to a
        /// centre from that centre's own plan and has nothing aboard to replay.
        /// </summary>
        [Fact]
        public void WhatAFeedIsTimedAndDegradedByIsNeverRecordedForASpan()
        {
            var channels = ContactPlanSource.Channels().ToDictionary(c => c.Topic);
            foreach (var topic in new[]
            {
                ContactPlanSource.DelayTopic, ContactPlanSource.SignalTopic, ContactPlanSource.DegradeTopic,
                ContactPlanSource.ActiveVesselDelayTopic, ContactPlanSource.PathTopic,
            })
            {
                Assert.True(channels.TryGetValue(topic, out var channel), topic + " is not declared by the contact plan");
                Assert.False(channel!.Recordable, topic + " would be carried as a span");
            }
        }
    }
}
