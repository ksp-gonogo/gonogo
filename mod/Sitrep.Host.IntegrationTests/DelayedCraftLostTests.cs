using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Sitrep.Contract;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Sitrep.Host.CommandCentres;
using Sitrep.Host.Flight;
using Xunit;

using static Sitrep.Host.IntegrationTests.WsTestHarness;

namespace Sitrep.Host.IntegrationTests
{
    /// <summary>
    /// The active craft is lost while its signal takes time to arrive. The game
    /// has no active vessel at once, and a command centre goes on being sent the
    /// craft's readings as they arrive, each at its own delay, until the loss
    /// itself is due. Holds for a screen already open and for one opened after
    /// the loss, for a topic kept in the craft's lane and for one that is not,
    /// and whatever the game does next.
    /// </summary>
    public class DelayedCraftLostTests
    {
        private static readonly TimeSpan Timeout = TestBudgets.Op;
        private const string Craft = "aaaaaaaa-0000-0000-0000-000000000000";
        private const string OtherCraft = "bbbbbbbb-0000-0000-0000-000000000000";
        private const string Far = "ground:far";
        private const string Near = "ground:near";
        private const string Following = "delayed-loss-test.flight";
        private const string Identity = "delayed-loss-test.identity";
        private const string Plain = "delayed-loss-test.plain";
        private const string ActiveVessel = SystemViewProvider.ActiveVesselTopic;
        private const double Delay = 30.0;
        private const double Start = 1000.0;
        private const double LostAt = 1101.0;

        private static readonly string[] CraftTopics = { Following, Identity, Plain };

        /// <summary>What the game reports once the craft is gone.</summary>
        public enum After
        {
            /// <summary>Still in the flight scene, the path still measured.</summary>
            FlightWithPath,

            /// <summary>Still in the flight scene, with no path to measure.</summary>
            FlightWithNoPath,

            /// <summary>At the Space Center at once.</summary>
            SpaceCenter,

            /// <summary>In the flight scene for ten seconds, then at the Space Center.</summary>
            FlightThenSpaceCenter,

            /// <summary>The craft is still flying: the game loads the Space Center for three seconds, then stands there.</summary>
            LeftAliveForSpaceCenter,
        }

        private static KspSnapshot Flying(double ut) => Flying(ut, Craft);

        private static KspSnapshot Flying(double ut, string craft) => new KspSnapshot
        {
            Ut = ut,
            Values = new Dictionary<string, object?>
            {
                ["vessel"] = new Dictionary<string, object?>
                {
                    ["identity"] = new Dictionary<string, object?> { ["id"] = craft, ["name"] = "Probe" },
                    ["reading"] = ut,
                },
                ["activeVessel"] = new Dictionary<string, object?> { ["vesselId"] = craft, ["name"] = "Probe" },
                ["delay"] = Delay,
                ["connected"] = true,
                ["scene"] = "FLIGHT",
            },
        };

        private static KspSnapshot Gone(double ut, After after)
        {
            var atSpaceCenter = after == After.SpaceCenter || after == After.LeftAliveForSpaceCenter || (after == After.FlightThenSpaceCenter && ut >= LostAt + 10.0);
            var path = !atSpaceCenter && after != After.FlightWithNoPath;
            return new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?>
                {
                    ["delay"] = path ? Delay : (double?)null,
                    ["connected"] = path ? true : (bool?)null,
                    ["scene"] = atSpaceCenter ? "SPACECENTER" : "FLIGHT",
                },
            };
        }

        /// <summary><paramref name="snapshot"/> with each of <paramref name="craft"/> in the world, at its own delay from home.</summary>
        private static KspSnapshot WithFleet(KspSnapshot snapshot, params (string Id, double Delay)[] craft)
        {
            foreach (var group in FleetDelayTests.FleetFixture(snapshot.Ut, craft).Values)
            {
                snapshot.Values[group.Key] = group.Value;
            }
            return snapshot;
        }

        /// <summary>The craft is gone and the game names it as the one it destroyed.</summary>
        private static KspSnapshot Destroyed(double ut)
        {
            var gone = Gone(ut, After.FlightWithNoPath);
            gone.Values[VesselViewProvider.DestroyedActiveVesselKey] = Craft;
            return gone;
        }

        /// <summary>What each screen was sent on opening, before its first drain.</summary>
        private readonly Dictionary<TestClient, List<StreamData<object?>>> _sentOnOpening = new();

        private async Task<List<StreamData<object?>>> Drain(ChannelEngine engine, TestClient client)
        {
            var frames = await DrainAllStreamDataAsync(engine, client);
            if (_sentOnOpening.Remove(client, out var first))
            {
                frames.InsertRange(0, first);
            }
            return frames;
        }

        private static void Ticks(ChannelEngine engine, double from, double to, Func<double, KspSnapshot> at)
        {
            for (var ut = from; ut <= to; ut += 1.0)
            {
                TickAndWaitForOutboxes(engine, ut, at(ut), Timeout);
            }
        }

        /// <summary>Ticks as the game does: the seat is read in the same frame as the snapshot.</summary>
        private static void Ticks(ChannelEngine engine, ActiveCraftSeat seat, double from, double to, Func<double, KspSnapshot> at) =>
            Ticks(engine, from, to, ut => seat.InTheSameFrameAs(at(ut)));

        private async Task<TestClient> Open(ChannelEngine engine, string? vantage = null)
        {
            var client = await TestClient.ConnectAsync(engine.BoundPort, Timeout);
            if (vantage != null)
            {
                await client.SendAsync(EnvelopeCodec.WriteSetVantage(new SetVantage { CentreId = vantage }));
            }
            foreach (var topic in CraftTopics.Append(ActiveVessel))
            {
                await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
            }
            // Waiting for each acknowledgement would drop the readings sent with it.
            _sentOnOpening[client] = await DrainAllStreamDataAsync(engine, client);
            return client;
        }

        private static void NothingEarly(IEnumerable<StreamData<object?>> frames, string screen)
        {
            foreach (var f in frames.Where(f => CraftTopics.Contains(f.Topic)))
            {
                Assert.True(
                    f.Meta.DeliveredAt - f.Meta.ValidAt >= Delay - 0.01,
                    screen + ": " + f.Topic + " (" + (f.Payload ?? "null") + ") of UT " + f.Meta.ValidAt + " from " + f.Meta.Source
                    + " arrived at " + f.Meta.DeliveredAt);
            }
        }

        private static StreamData<object?>? Newest(IEnumerable<StreamData<object?>> frames, string topic) =>
            frames.LastOrDefault(f => f.Topic == topic);

        [Theory]
        [InlineData(After.FlightWithPath)]
        [InlineData(After.FlightWithNoPath)]
        [InlineData(After.SpaceCenter)]
        [InlineData(After.FlightThenSpaceCenter)]
        [InlineData(After.LeftAliveForSpaceCenter)]
        public async Task EveryScreenGoesOnSeeingTheDelayedCraftUntilItsLossIsDue(After after)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                await using var open = await Open(engine);
                Ticks(engine, Start, LostAt - 1.0, Flying);
                await Drain(engine, open);

                if (after == After.LeftAliveForSpaceCenter)
                {
                    engine.SetGameState(GamePhase.Loading, "SPACECENTER");
                    Ticks(engine, LostAt, LostAt + 3.0, ut => Gone(ut, after));
                    engine.SetGameState(GamePhase.Ready, "SPACECENTER");
                }
                Ticks(engine, after == After.LeftAliveForSpaceCenter ? LostAt + 4.0 : LostAt, LostAt + 15.0, ut => Gone(ut, after));
                var seen = await Drain(engine, open);
                Assert.Null(Newest(seen, ActiveVessel)!.Payload);
                NothingEarly(seen, "open screen");
                Assert.Equal(LostAt + 15.0 - Delay, Convert.ToDouble(Newest(seen, Following)!.Payload), 3);
                Assert.Equal(LostAt + 15.0 - Delay, Convert.ToDouble(Newest(seen, Plain)!.Payload), 3);

                await using var late = await Open(engine);
                Ticks(engine, LostAt + 16.0, LostAt + 25.0, ut => Gone(ut, after));
                var lateSeen = await Drain(engine, late);
                NothingEarly(lateSeen, "late screen");
                foreach (var topic in CraftTopics)
                {
                    Assert.True(Newest(lateSeen, topic)?.Payload != null, "the late screen was shown no value of " + topic);
                }
                seen = await Drain(engine, open);
                NothingEarly(seen, "open screen");
                Assert.DoesNotContain(seen, f => CraftTopics.Contains(f.Topic) && f.Payload == null);

                Ticks(engine, LostAt + 26.0, LostAt + Delay + 5.0, ut => Gone(ut, after));
                foreach (var (name, screen) in new[] { ("open screen", open), ("late screen", late) })
                {
                    var end = await Drain(engine, screen);
                    NothingEarly(end, name);
                    foreach (var topic in CraftTopics)
                    {
                        var last = Newest(end, topic);
                        Assert.True(last != null && last.Payload == null, name + " was never told " + topic + " is gone");
                    }
                }

                await using var afterwards = await Open(engine);
                Ticks(engine, LostAt + Delay + 6.0, LostAt + Delay + 7.0, ut => Gone(ut, after));
                var told = await Drain(engine, afterwards);
                foreach (var topic in CraftTopics)
                {
                    Assert.Null(Newest(told, topic)?.Payload);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>The crew aboard and a command centre with no delay to the craft are told the instant it is gone, and are not sent its past afterwards, while a far centre is still shown it flying.</summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task TheOwnSeatAndACentreWithNoDelaySeeTheLossAtOnce(bool namedAsDestroyed)
        {
            KspSnapshot Lost(double ut) => namedAsDestroyed ? Destroyed(ut) : Gone(ut, After.FlightWithNoPath);
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far, Near));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                Ticks(engine, seat, Start, Start, Flying);
                await using var pilot = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await using var chosenSeat = await Open(engine, "vessel:" + Craft);
                await using var near = await Open(engine, Near);
                await using var far = await Open(engine, Far);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Flying);
                foreach (var client in new[] { pilot, chosenSeat, near, far })
                {
                    await Drain(engine, client);
                }

                Ticks(engine, seat, LostAt, LostAt + 10.0, Lost);
                await using var latePilot = await Open(engine, ChannelEngine.ActiveCraftVantage);
                Ticks(engine, seat, LostAt + 11.0, LostAt + 12.0, Lost);

                foreach (var (name, client) in new[] { ("pilot", pilot), ("chosen seat", chosenSeat), ("near centre", near), ("late pilot", latePilot) })
                {
                    var frames = await Drain(engine, client);
                    foreach (var topic in CraftTopics)
                    {
                        var ofTopic = frames.Where(f => f.Topic == topic).ToList();
                        Assert.True(ofTopic.Count > 0 && ofTopic[^1].Payload == null, name + " was not told at once that " + topic + " is gone");
                    }
                }
                var farSeen = await Drain(engine, far);
                NothingEarly(farSeen, "far centre");
                Assert.All(CraftTopics, topic => Assert.NotNull(Newest(farSeen, topic)?.Payload ?? (topic == Identity ? "unchanged" : null)));

                Ticks(engine, seat, LostAt + 13.0, LostAt + Delay + 5.0, Lost);
                foreach (var client in new[] { pilot, chosenSeat, near, latePilot })
                {
                    Assert.DoesNotContain(await Drain(engine, client), f => CraftTopics.Contains(f.Topic) && f.Payload != null);
                }
                var end = await Drain(engine, far);
                Assert.All(CraftTopics, topic => Assert.Null(Newest(end, topic)!.Payload));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A joined pilot is told at once that the craft was destroyed, in contact or not. A
        /// ground screen, whether it chose its centre or not, is told one delay later, and
        /// never when the craft was out of contact. Turning signal delay on during the flight
        /// changes neither.
        /// </summary>
        [Theory]
        [InlineData(true, false)]
        [InlineData(true, true)]
        [InlineData(false, false)]
        [InlineData(false, true)]
        public async Task OnlyThePilotIsToldAtOnceThatTheCraftWasDestroyed(bool inContact, bool delayTurnedOnInFlight)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.RegisterUplink(new LinkReports());
            engine.Start();
            try
            {
                var topics = CraftTopics.Concat(LinkReports.Topics).ToArray();
                async Task<TestClient> OpenAll(string? vantage = null)
                {
                    var client = await Open(engine, vantage);
                    foreach (var topic in LinkReports.Topics)
                    {
                        await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                    }
                    return client;
                }
                KspSnapshot Fly(double ut)
                {
                    var delay = delayTurnedOnInFlight && ut < LostAt - 40.0 ? 0.0 : Delay;
                    seat.HomeDelay = delay;
                    seat.HomeInReach = inContact || ut < LostAt - 10.0;
                    var flying = Flying(ut);
                    flying.Values["delay"] = seat.HomeInReach ? delay : (double?)null;
                    flying.Values["connected"] = seat.HomeInReach;
                    return flying;
                }

                Ticks(engine, seat, Start, Start, Fly);
                await using var pilot = await OpenAll(ChannelEngine.ActiveCraftVantage);
                await using var unpicked = await OpenAll();
                await using var picked = await OpenAll(Far);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Fly);
                var aboard = await Drain(engine, pilot);
                Assert.All(new[] { Following, Plain }, topic => Assert.Equal(LostAt - 1.0, Convert.ToDouble(Newest(aboard, topic)!.Payload), 3));
                foreach (var screen in new[] { unpicked, picked })
                {
                    var before = await Drain(engine, screen);
                    Assert.All(topics, topic => Assert.NotNull(Newest(before, topic)?.Payload));
                }

                Ticks(engine, seat, LostAt, LostAt, Destroyed);
                var told = await Drain(engine, pilot);
                foreach (var topic in topics)
                {
                    Assert.True(Newest(told, topic) is { Payload: null }, "the pilot was not told at once that " + topic + " is gone");
                }

                Ticks(engine, seat, LostAt + 1.0, LostAt + Delay - 2.0, Destroyed);
                await using var latePilot = await OpenAll(ChannelEngine.ActiveCraftVantage);
                Assert.DoesNotContain(await Drain(engine, latePilot), f => topics.Contains(f.Topic) && f.Payload != null);
                foreach (var screen in new[] { unpicked, picked })
                {
                    Assert.DoesNotContain(await Drain(engine, screen), f => topics.Contains(f.Topic) && f.Payload == null);
                }

                Ticks(engine, seat, LostAt + Delay - 1.0, LostAt + Delay + 15.0, Destroyed);
                Assert.DoesNotContain(await Drain(engine, pilot), f => topics.Contains(f.Topic) && f.Payload != null);
                foreach (var screen in new[] { unpicked, picked })
                {
                    var end = await Drain(engine, screen);
                    foreach (var topic in topics)
                    {
                        Assert.Equal(inContact, end.Any(f => f.Topic == topic && f.Payload == null));
                    }
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A destroyed craft's report of its end reaches its own crew at once, in contact or not,
        /// and a screen that joins at the wreck. The ground hears it one delay later, and never
        /// when the craft was out of contact.
        /// </summary>
        [Theory]
        [InlineData(true, true, false)]
        [InlineData(true, true, true)]
        [InlineData(false, true, false)]
        [InlineData(false, true, true)]
        [InlineData(true, false, false)]
        [InlineData(false, false, false)]
        [InlineData(false, false, true)]
        public async Task ThePilotIsSentTheReportOfTheEndAtOnce(bool inContact, bool linkMeasured, bool reportedAheadOfTheTick)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat { NotesTheCraft = linkMeasured };
            var up = new Up();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(up);
            engine.Start();
            try
            {
                async Task<TestClient> OpenAll(string vantage)
                {
                    var client = await Open(engine, vantage);
                    await client.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = FlightTopics.EndedTopic }));
                    return client;
                }
                KspSnapshot Fly(double ut)
                {
                    seat.HomeInReach = inContact || ut < LostAt - 40.0;
                    var flying = WithFleet(Flying(ut), (Craft, Delay));
                    flying.Values["delay"] = seat.HomeInReach ? Delay : (double?)null;
                    flying.Values["connected"] = seat.HomeInReach;
                    return flying;
                }
                void Report() => ((ICraftSaidPublisher)up.Ended!).PublishSaidBy(
                    Craft, new FlightEnded { FlightId = "f1", VesselId = Craft, VesselName = "Probe", Reason = FlightEndReason.Crashed, Ut = LostAt - 0.5 }, LostAt - 0.5);
                static int Reports(IEnumerable<StreamData<object?>> frames) => frames.Count(f => f.Topic == FlightTopics.EndedTopic && f.Payload != null);

                Ticks(engine, seat, Start, Start, Fly);
                await using var pilot = await OpenAll(ChannelEngine.ActiveCraftVantage);
                await using var ground = await OpenAll(Far);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Fly);
                await Drain(engine, pilot);
                await Drain(engine, ground);

                if (reportedAheadOfTheTick)
                {
                    Report();
                }
                Ticks(engine, seat, LostAt, LostAt, Destroyed);
                if (!reportedAheadOfTheTick)
                {
                    Report();
                }
                Ticks(engine, seat, LostAt + 1.0, LostAt + 2.0, Destroyed);
                Assert.True(Reports(await Drain(engine, pilot)) > 0, "the pilot was not sent the report of the end");
                await using var latePilot = await OpenAll(ChannelEngine.ActiveCraftVantage);
                Ticks(engine, seat, LostAt + 3.0, LostAt + Delay - 4.0, Destroyed);
                Assert.True(Reports(await Drain(engine, latePilot)) > 0, "a pilot who joined at the wreck was not sent the report of the end");
                Assert.Equal(0, Reports(await Drain(engine, ground)));

                Ticks(engine, seat, LostAt + Delay - 3.0, LostAt + (4 * Delay), Destroyed);
                await using var lateGround = await OpenAll(Far);
                Ticks(engine, seat, LostAt + (4 * Delay) + 1.0, LostAt + (4 * Delay) + 3.0, Destroyed);
                Assert.Equal(inContact, Reports(await Drain(engine, ground)) > 0);
                Assert.Equal(inContact, Reports(await Drain(engine, lateGround)) > 0);

                Ticks(engine, seat, LostAt + (4 * Delay) + 4.0, LostAt + (4 * Delay) + 6.0, ut => Flying(ut, OtherCraft));
                await using var nextPilot = await OpenAll(ChannelEngine.ActiveCraftVantage);
                Ticks(engine, seat, LostAt + (4 * Delay) + 7.0, LostAt + (6 * Delay), ut => Flying(ut, OtherCraft));
                if (!inContact)
                {
                    Assert.Equal(0, Reports(await Drain(engine, nextPilot)));
                    Assert.Equal(0, Reports(await Drain(engine, ground)));
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>While the pilot is at one wreck, another craft lost out of contact reports its end to nobody, the pilot included.</summary>
        [Fact]
        public async Task ThePilotAtAWreckIsNotSentTheEndOfAnotherCraftOutOfContact()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat { NotesTheCraft = true, AlsoDark = OtherCraft };
            var up = new Up();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(up);
            engine.Start();
            try
            {
                Ticks(engine, seat, Start, Start, Flying);
                await using var pilot = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await pilot.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = FlightTopics.EndedTopic }));
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Flying);
                Ticks(engine, seat, LostAt, LostAt, Destroyed);
                ((ICraftSaidPublisher)up.Ended!).PublishSaidBy(
                    OtherCraft, new FlightEnded { FlightId = "f2", VesselId = OtherCraft, VesselName = "Other", Reason = FlightEndReason.Crashed, Ut = LostAt }, LostAt);
                Ticks(engine, seat, LostAt + 1.0, LostAt + (2 * Delay), Destroyed);
                Assert.DoesNotContain(await Drain(engine, pilot), f => f.Topic == FlightTopics.EndedTopic && f.Payload != null);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The crew of another craft, still flying, learn that this one was destroyed one delay
        /// after it was, as a ground centre does, and go on reading their own craft.
        /// </summary>
        [Fact]
        public async Task TheSeatOfAnotherCraftIsNotToldAtOnceThatThisOneWasDestroyed()
        {
            const string itsOwn = "trackingStation.vessel." + OtherCraft + ".orbit";
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat { AlsoCrewed = OtherCraft };
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far, Near));
            engine.RegisterCommandCentreSource(new Places("lost-crewed-test", CommandCentreKind.CrewedVessel, "vessel:" + OtherCraft));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.RegisterUplink(new FleetDelayTestUplink());
            engine.Start();
            try
            {
                KspSnapshot Fly(double ut) => WithFleet(Flying(ut), (OtherCraft, Delay));
                KspSnapshot Lost(double ut) => WithFleet(Destroyed(ut), (OtherCraft, Delay));
                Ticks(engine, seat, Start, Start, Fly);
                await using var other = await Open(engine, "vessel:" + OtherCraft);
                await other.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = itsOwn }));
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Fly);
                Assert.NotNull(Newest(await Drain(engine, other), Following)?.Payload);

                Ticks(engine, seat, LostAt, LostAt + Delay - 2.0, Lost);
                var before = await Drain(engine, other);
                NothingEarly(before, "other craft's seat");
                Assert.DoesNotContain(before, f => CraftTopics.Contains(f.Topic) && f.Payload == null);

                Ticks(engine, seat, LostAt + Delay - 1.0, LostAt + Delay + 5.0, Lost);
                var end = await Drain(engine, other);
                Assert.All(CraftTopics, topic => Assert.Null(Newest(end, topic)!.Payload));
                Assert.DoesNotContain(before.Concat(end), f => f.Topic == itsOwn && f.Payload == null);
                Assert.Equal(LostAt + Delay + 5.0, Newest(end, itsOwn)!.Meta.ValidAt, 3);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A tick on which the game names neither an active craft nor a destroyed one is not the craft's end: its seat reads it live from the next tick.</summary>
        [Fact]
        public async Task OneTickThatNamesNoCraftDoesNotEndIt()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far, Near));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                Ticks(engine, seat, Start, Start, Flying);
                await using var pilot = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await using var chosenSeat = await Open(engine, "vessel:" + Craft);
                await using var far = await Open(engine, Far);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Flying);
                Ticks(engine, seat, LostAt, LostAt, ut => Gone(ut, After.FlightWithNoPath));
                Ticks(engine, seat, LostAt + 1.0, LostAt + Delay + 10.0, Flying);

                foreach (var (name, client, delay) in new[] { ("pilot", pilot, 0.0), ("chosen seat", chosenSeat, 0.0), ("far centre", far, Delay) })
                {
                    var frames = await Drain(engine, client);
                    foreach (var topic in new[] { Following, Plain })
                    {
                        var last = Newest(frames, topic);
                        Assert.True(last?.Payload != null, name + " lost " + topic);
                        Assert.Equal(LostAt + Delay + 10.0 - delay, Convert.ToDouble(last!.Payload), 3);
                    }
                    Assert.NotNull(Newest(frames, Identity)?.Payload);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>What happens to the game after the craft a screen chose to stand at is lost.</summary>
        public enum Then
        {
            NothingMore,
            AnotherCraftIsFlown,
            ItWasRecovered,
            TheFlightIsReverted,
        }

        /// <summary>
        /// A screen that chose the lost craft as its command centre is moved to home, which
        /// has not heard of the loss for the craft's delay. It is moved when that is due, so
        /// it is never shown the craft flying again. A recovery is known at home at once and
        /// a revert undoes the flight, so neither waits.
        /// </summary>
        [Theory]
        [InlineData(Then.NothingMore)]
        [InlineData(Then.AnotherCraftIsFlown)]
        [InlineData(Then.ItWasRecovered)]
        [InlineData(Then.TheFlightIsReverted)]
        public async Task AScreenThatChoseTheLostCraftIsMovedHomeOnlyOnceHomeHasHeard(Then then)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0) { CentreGoneAfter = TimeSpan.Zero };
            var seat = new ActiveCraftSeat();
            var up = new Up();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(up);
            engine.Start();
            try
            {
                Ticks(engine, seat, Start, Start, Flying);
                await using var chosen = await Open(engine, "vessel:" + Craft);
                await using var follower = await Open(engine, ChannelEngine.ActiveCraftVantage);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Flying);
                await Drain(engine, chosen);
                await Drain(engine, follower);

                KspSnapshot NoCraft(double ut) => Gone(ut, After.FlightWithNoPath);
                Ticks(engine, seat, LostAt, LostAt + 2.0, NoCraft);
                // The follower is re-pointed in the tick of the loss, so readings made before it are sent beside the word of it.
                await Drain(engine, follower);

                if (then == Then.ItWasRecovered)
                {
                    up.Ended!.Publish(new FlightEnded { FlightId = "f1", VesselId = Craft, VesselName = "Probe", Reason = FlightEndReason.Recovered, Ut = LostAt + 2.0 }, LostAt + 2.0);
                    Ticks(engine, seat, LostAt + 3.0, LostAt + 8.0, NoCraft);
                    Assert.Equal(1, (await DrainWithRefusals(engine, chosen)).Refusals);
                    return;
                }
                if (then == Then.TheFlightIsReverted)
                {
                    engine.SetGameState(GamePhase.Loading, "EDITOR");
                    Ticks(engine, seat, Start, Start, NoCraft);
                    engine.SetGameState(GamePhase.Ready, "EDITOR");
                    Ticks(engine, seat, Start + 1.0, Start + 8.0, NoCraft);
                    Assert.Equal(1, (await DrainWithRefusals(engine, chosen)).Refusals);
                    return;
                }

                KspSnapshot Later(double ut) => then == Then.AnotherCraftIsFlown && ut >= LostAt + 5.0 ? Flying(ut, OtherCraft) : NoCraft(ut);
                Ticks(engine, seat, LostAt + 3.0, LostAt + Delay - 2.0, Later);
                var before = await DrainWithRefusals(engine, chosen);
                Assert.Equal(0, before.Refusals);
                foreach (var topic in CraftTopics)
                {
                    var ofTopic = before.Frames.Where(f => f.Topic == topic).ToList();
                    Assert.True(ofTopic.Count > 0 && ofTopic.All(f => f.Payload == null), "the screen was shown " + topic + " after it was told the craft was gone");
                }

                Ticks(engine, seat, LostAt + Delay - 1.0, LostAt + Delay + 10.0, Later);
                var after = await DrainWithRefusals(engine, chosen);
                Assert.Equal(1, after.Refusals);
                Assert.DoesNotContain(after.Frames, f => CraftTopics.Contains(f.Topic) && f.Payload != null && f.Meta.ValidAt < LostAt);
                if (then == Then.AnotherCraftIsFlown)
                {
                    NothingEarly(after.Frames.Where(f => f.Payload != null), "the screen moved home");
                    Assert.Equal(LostAt + 10.0, Convert.ToDouble(Newest(after.Frames, Plain)!.Payload), 3);
                    return;
                }
                Assert.All(CraftTopics, topic => Assert.Null(Newest(after.Frames, topic)!.Payload));
                Assert.All(CraftTopics, topic => Assert.Equal(Far, Newest(after.Frames, topic)!.Meta.Vantage));
                // A screen that follows the active craft is told at once as well, and is never shown it again either.
                Assert.DoesNotContain((await DrainWithRefusals(engine, follower)).Frames, f => CraftTopics.Contains(f.Topic) && f.Payload != null);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>How a screen that follows the active craft comes to have another to follow.</summary>
        public enum Next
        {
            /// <summary>The craft is lost and an uncrewed one is flown five seconds later.</summary>
            SoonAfterALoss,

            /// <summary>The craft is lost and an uncrewed one is flown once home has long known.</summary>
            LongAfterALoss,

            /// <summary>The craft is left flying for the Space Center, and an uncrewed one is flown five seconds after it has loaded.</summary>
            AfterTheSpaceCenter,

            /// <summary>The craft is lost with no path home, so home never hears, and an uncrewed one is flown much later.</summary>
            AfterALossOutOfContact,
        }

        /// <summary>
        /// A screen that follows the active craft is told at once that the craft is gone and
        /// is not shown it again. It reads the craft flown next live, crewed or not, while
        /// home goes on being shown the first until word of it is due.
        /// </summary>
        [Theory]
        [InlineData(Next.SoonAfterALoss)]
        [InlineData(Next.LongAfterALoss)]
        [InlineData(Next.AfterTheSpaceCenter)]
        [InlineData(Next.AfterALossOutOfContact)]
        public async Task AScreenThatFollowsIsNotShownTheCraftLeftAndReadsTheNextOneLive(Next how)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                var homeHears = how != Next.AfterALossOutOfContact;
                KspSnapshot Fly(double ut)
                {
                    seat.HomeInReach = homeHears || ut < LostAt - 10.0;
                    return Flying(ut);
                }
                Ticks(engine, seat, Start, Start, Fly);
                await using var follower = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await using var home = await Open(engine);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Fly);
                Assert.Equal(LostAt - 1.0, Convert.ToDouble(Newest(await Drain(engine, follower), Plain)!.Payload), 3);
                await Drain(engine, home);

                var after = how == Next.AfterTheSpaceCenter ? After.SpaceCenter : After.FlightWithNoPath;
                var goneAt = LostAt;
                if (how == Next.AfterTheSpaceCenter)
                {
                    engine.SetGameState(GamePhase.Loading, "SPACECENTER");
                    Ticks(engine, seat, LostAt, LostAt + 2.0, ut => Gone(ut, after));
                    // Until the scene has loaded the engine cannot say the craft is gone, and home's older view of it is not shown either.
                    Assert.DoesNotContain(await Drain(engine, follower), f => CraftTopics.Contains(f.Topic) && f.Payload != null);
                    engine.SetGameState(GamePhase.Ready, "SPACECENTER");
                    goneAt = LostAt + 3.0;
                }
                var flownAt = goneAt + (how == Next.LongAfterALoss || !homeHears ? Delay + 20.0 : 5.0);
                Ticks(engine, seat, goneAt, goneAt, ut => Gone(ut, after));
                var told = await Drain(engine, follower);
                Assert.All(CraftTopics, topic => Assert.Contains(told, f => f.Topic == topic && f.Payload == null));
                Ticks(engine, seat, goneAt + 1.0, flownAt - 1.0, ut => Gone(ut, after));
                Assert.DoesNotContain(told.Concat(await Drain(engine, follower)), f => CraftTopics.Contains(f.Topic) && f.Payload != null);

                seat.HomeInReach = true;
                Ticks(engine, seat, flownAt, flownAt + 3.0, ut => Flying(ut, OtherCraft));
                var seen = await Drain(engine, follower);
                Assert.DoesNotContain(seen, f => CraftTopics.Contains(f.Topic) && f.Payload != null && f.Meta.ValidAt < flownAt);
                foreach (var topic in new[] { Plain, Following })
                {
                    Assert.Equal(flownAt + 3.0, Convert.ToDouble(Newest(seen, topic)!.Payload), 3);
                }

                var atHome = await Drain(engine, home);
                NothingEarly(atHome.Where(f => f.Payload != null), "home");
                if (flownAt < LostAt + Delay)
                {
                    Assert.Equal(flownAt + 3.0 - Delay, Convert.ToDouble(Newest(atHome, Plain)!.Payload), 3);
                }
                Ticks(engine, seat, flownAt + 4.0, flownAt + Delay + 5.0, ut => Flying(ut, OtherCraft));
                atHome = await Drain(engine, home);
                NothingEarly(atHome.Where(f => f.Payload != null), "home");
                Assert.Equal(flownAt + 5.0, Convert.ToDouble(Newest(atHome, Plain)!.Payload), 3);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The reports of the active craft's link cross a blackout that holds everything else,
        /// so home is sent them until the loss is due. A screen that was aboard is sent none of
        /// them after the loss, or it would read the lost craft's link as up at home's distance.
        /// </summary>
        [Fact]
        public async Task AScreenThatWasAboardIsNotSentHomesOlderReportsOfTheLostCraftsLink()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.RegisterUplink(new LinkReports());
            engine.Start();
            try
            {
                Ticks(engine, seat, Start, Start, Flying);
                await using var follower = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await using var home = await Open(engine);
                foreach (var screen in new[] { follower, home })
                {
                    foreach (var topic in LinkReports.Topics)
                    {
                        await screen.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = topic }));
                    }
                }
                await Drain(engine, follower);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Flying);
                var aboard = await Drain(engine, follower);
                Assert.All(LinkReports.Topics, topic => Assert.Equal(LostAt - 1.0, Convert.ToDouble(Newest(aboard, topic)!.Payload), 3));
                await Drain(engine, home);

                Ticks(engine, seat, LostAt, LostAt + Delay - 5.0, ut => Gone(ut, After.FlightWithNoPath));
                var told = await Drain(engine, follower);
                Assert.All(CraftTopics, topic => Assert.Null(Newest(told, topic)!.Payload));
                Assert.DoesNotContain(told, f => LinkReports.Topics.Contains(f.Topic) && f.Payload != null);
                var atHome = await Drain(engine, home);
                Assert.All(LinkReports.Topics, topic => Assert.Equal(LostAt - 5.0, Convert.ToDouble(Newest(atHome, topic)!.Payload), 3));

                Ticks(engine, seat, LostAt + Delay - 4.0, LostAt + Delay + 5.0, ut => Gone(ut, After.FlightWithNoPath));
                Assert.DoesNotContain(await Drain(engine, follower), f => (LinkReports.Topics.Contains(f.Topic) || CraftTopics.Contains(f.Topic)) && f.Payload != null);
                Ticks(engine, seat, LostAt + Delay + 6.0, LostAt + Delay + 8.0, ut => Flying(ut, OtherCraft));
                var next = await Drain(engine, follower);
                Assert.All(LinkReports.Topics, topic => Assert.Equal(LostAt + Delay + 8.0, Convert.ToDouble(Newest(next, topic)!.Payload), 3));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// A command centre source that fails leaves the engine with the seats it last read, so
        /// a craft can be active in a tick that lists no seat for it. A follower is not shown
        /// the craft it was aboard then either, and reads the new one once its seat is listed.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public async Task ACraftWhoseSeatIsListedLateDoesNotSendAFollowerHomesViewOfTheLastOne(bool homeHears)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            var ground = new Places("lost-ground-test", CommandCentreKind.GroundStation, Far);
            engine.RegisterCommandCentreSource(ground);
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                KspSnapshot Fly(double ut)
                {
                    seat.HomeInReach = homeHears || ut < LostAt - 10.0;
                    return Flying(ut);
                }
                Ticks(engine, seat, Start, Start, Fly);
                await using var follower = await Open(engine, ChannelEngine.ActiveCraftVantage);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Fly);
                await Drain(engine, follower);

                Ticks(engine, seat, LostAt, LostAt + 4.0, ut => Gone(ut, After.FlightWithNoPath));
                ground.Fails = true;
                Ticks(engine, seat, LostAt + 5.0, LostAt + 7.0, ut => Flying(ut, OtherCraft));
                Assert.DoesNotContain(await Drain(engine, follower), f => CraftTopics.Contains(f.Topic) && f.Payload != null);
                ground.Fails = false;
                Ticks(engine, seat, LostAt + 8.0, LostAt + 10.0, ut => Flying(ut, OtherCraft));
                var seen = await Drain(engine, follower);
                Assert.DoesNotContain(seen, f => CraftTopics.Contains(f.Topic) && f.Payload != null && f.Meta.ValidAt < LostAt);
                Assert.Equal(LostAt + 10.0, Convert.ToDouble(Newest(seen, Plain)!.Payload), 3);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>The events a flight ends in reach a screen that was aboard as they happen, every one of them, and so do those of the craft flown next.</summary>
        [Fact]
        public async Task AScreenThatWasAboardIsSentEveryEventOfTheLossAndOfTheNextCraftAtOnce()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            var up = new Up();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(up);
            engine.Start();
            try
            {
                void Ended(string flight, string craft, double ut) =>
                    up.Ended!.Publish(new FlightEnded { FlightId = flight, VesselId = craft, VesselName = "Probe", Reason = FlightEndReason.Crashed, Ut = ut }, ut);
                static List<object?> Flights(IEnumerable<StreamData<object?>> frames) =>
                    frames.Where(f => f.Topic == FlightTopics.EndedTopic && f.Payload != null).Select(f => ((IDictionary<string, object?>)f.Payload!)["flightId"]).ToList();

                Ticks(engine, seat, Start, Start, Flying);
                await using var follower = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await follower.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = FlightTopics.EndedTopic }));
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Flying);
                await Drain(engine, follower);

                Ticks(engine, seat, LostAt, LostAt, ut => Gone(ut, After.FlightWithNoPath));
                Ended("f1", Craft, LostAt);
                Ended("f2", Craft, LostAt);
                Ticks(engine, seat, LostAt + 1.0, LostAt + 4.0, ut => Gone(ut, After.FlightWithNoPath));
                Assert.Equal(new object?[] { "f1", "f2" }, Flights(await Drain(engine, follower)));

                Ticks(engine, seat, LostAt + 5.0, LostAt + 6.0, ut => Flying(ut, OtherCraft));
                Ended("f3", OtherCraft, LostAt + 6.0);
                Ticks(engine, seat, LostAt + 7.0, LostAt + 8.0, ut => Flying(ut, OtherCraft));
                Assert.Contains("f3", Flights(await Drain(engine, follower)));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The Topics kept for each craft by its id describe the craft left as well: a screen
        /// that was aboard is not sent home's older readings of it, nor, when it flies on, any
        /// reading before home has it.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public async Task AScreenThatWasAboardIsNotSentHomesOlderReadingsOfTheCraftById(bool fliesOn)
        {
            const string byId = "trackingStation.vessel." + Craft + ".orbit";
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var seat = new ActiveCraftSeat();
            engine.RegisterCommandCentreSource(new Places("lost-ground-test", CommandCentreKind.GroundStation, Far));
            engine.RegisterCommandCentreSeatSource(seat);
            engine.RegisterUplink(seat);
            engine.RegisterUplink(new Up());
            engine.RegisterUplink(new FleetDelayTestUplink());
            engine.Start();
            try
            {
                KspSnapshot Fly(double ut) => WithFleet(Flying(ut), (Craft, Delay));
                KspSnapshot Left(double ut) => WithFleet(Gone(ut, After.FlightWithNoPath), (fliesOn ? Craft : OtherCraft, Delay));
                Ticks(engine, seat, Start, Start, Fly);
                await using var follower = await Open(engine, ChannelEngine.ActiveCraftVantage);
                await follower.SendAsync(EnvelopeCodec.WriteSubscribe(new Subscribe { Topic = byId }));
                await Drain(engine, follower);
                Ticks(engine, seat, Start + 1.0, LostAt - 1.0, Fly);
                Assert.Equal(LostAt - 1.0, Newest(await Drain(engine, follower), byId)!.Meta.ValidAt, 3);

                seat.InOrbit = new[] { fliesOn ? Craft : OtherCraft };
                Ticks(engine, seat, LostAt, LostAt + Delay + 10.0, Left);
                var seen = (await Drain(engine, follower)).Where(f => f.Topic == byId && f.Payload != null).ToList();
                Assert.DoesNotContain(seen, f => f.Meta.ValidAt < LostAt - 1.0);
                Assert.DoesNotContain(seen, f => f.Meta.DeliveredAt - f.Meta.ValidAt < Delay - 0.01);
                if (fliesOn)
                {
                    Assert.Equal(LostAt + 10.0, seen[^1].Meta.ValidAt, 3);
                }
            }
            finally
            {
                engine.Stop();
            }
        }

        private static async Task<(int Refusals, List<StreamData<object?>> Frames)> DrainWithRefusals(ChannelEngine engine, TestClient client)
        {
            var refusals = 0;
            var frames = new List<StreamData<object?>>();
            foreach (var raw in await ReceiveAllSentAsync(engine, client))
            {
                switch (EnvelopeCodec.ParseServerMessage(raw))
                {
                    case ErrorMsg error when error.Code == FaultCode.UnknownVantage:
                        refusals++;
                        break;
                    case StreamData<object?> frame:
                        frames.Add(frame);
                        break;
                }
            }
            return (refusals, frames);
        }

        /// <summary>A recovery is made on the ground, so it is known at once, whether it is announced before the craft is gone, with it or after.</summary>
        [Theory]
        [InlineData(-0.5)]
        [InlineData(0.0)]
        [InlineData(2.5)]
        public async Task ARecoveredCraftIsGoneAtOnce(double announcedAfter)
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            var up = new Up();
            engine.RegisterUplink(up);
            engine.Start();
            try
            {
                await using var open = await Open(engine);
                Ticks(engine, Start, LostAt - 1.0, Flying);
                await Drain(engine, open);
                KspSnapshot After(double ut) => Gone(ut, DelayedCraftLostTests.After.SpaceCenter);
                var announcedUt = LostAt + announcedAfter;
                Ticks(engine, LostAt, announcedUt, After);
                up.Ended!.Publish(new FlightEnded { FlightId = "f1", VesselId = Craft, VesselName = "Probe", Reason = FlightEndReason.Recovered, Ut = announcedUt }, announcedUt);
                Ticks(engine, Math.Max(LostAt, Math.Floor(announcedUt) + 1.0), LostAt + 5.0, After);
                var seen = await Drain(engine, open);
                Assert.All(CraftTopics, topic => Assert.Contains(seen, f => f.Topic == topic && f.Payload == null));
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>
        /// The game's active craft changing from one to another, as a switch does and
        /// as a docking that merges the active craft into the other does. The craft
        /// shown is the new one, and each of its readings comes at its own delay.
        /// </summary>
        [Fact]
        public async Task ChangingToAnotherCraftShowsNoReadingEarly()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                await using var open = await Open(engine);
                Ticks(engine, Start, LostAt - 1.0, Flying);
                await Drain(engine, open);
                Ticks(engine, LostAt, LostAt + Delay + 5.0, ut => Flying(ut, OtherCraft));
                var seen = await Drain(engine, open);
                NothingEarly(seen.Where(f => f.Payload != null), "open screen");
                Assert.Equal(LostAt + 5.0, Convert.ToDouble(Newest(seen, Following)!.Payload), 3);
            }
            finally
            {
                engine.Stop();
            }
        }

        /// <summary>A craft lost and another flown before the word of it is due: the screen shows the new craft, and the old one's withdrawal does not blank it.</summary>
        [Fact]
        public async Task ACraftFlownBeforeTheLossIsDueIsNotBlankedByIt()
        {
            using var engine = new ChannelEngine("ws://127.0.0.1:0", networkDelaySeconds: 0);
            engine.RegisterUplink(new Up());
            engine.Start();
            try
            {
                await using var open = await Open(engine);
                Ticks(engine, Start, LostAt - 1.0, Flying);
                Ticks(engine, LostAt, LostAt + 4.0, ut => Gone(ut, After.SpaceCenter));
                Ticks(engine, LostAt + 5.0, LostAt + 45.0, ut => Flying(ut, OtherCraft));
                var seen = await Drain(engine, open);
                NothingEarly(seen.Where(f => f.Payload != null), "open screen");
                Assert.All(CraftTopics, topic => Assert.NotNull(Newest(seen, topic)!.Payload));
                Assert.Equal(LostAt + 45.0 - Delay, Convert.ToDouble(Newest(seen, Plain)!.Payload), 3);
            }
            finally
            {
                engine.Stop();
            }
        }

        private sealed class Places : ICommandCentreSource
        {
            private readonly CommandCentreKind _kind;
            private readonly string[] _ids;

            public Places(string providerId, CommandCentreKind kind, params string[] ids)
            {
                ProviderId = providerId;
                _kind = kind;
                _ids = ids;
            }

            /// <summary>Set while the source throws when it is read.</summary>
            public bool Fails { get; set; }

            public string ProviderId { get; }

            public IEnumerable<ICommandCentre> Enumerate() =>
                Fails ? throw new InvalidOperationException("the centres cannot be read") : _ids.Select(id => (ICommandCentre)new Place(id, _kind));

            public sealed class Place : ICommandCentre
            {
                public Place(string id, CommandCentreKind kind)
                {
                    Id = id;
                    Kind = kind;
                }

                public string Id { get; }
                public string DisplayName => Id;
                public CommandCentreKind Kind { get; }
                public int? BodyIndex => null;
                public double? Latitude => null;
                public double? Longitude => null;
                public bool IsActiveNow() => true;
            }
        }

        /// <summary>
        /// The seat the game lists: the active craft, whatever it carries, and nothing while
        /// there is none. Writes the delay rows inside the tick, as the game's own ledger does.
        /// </summary>
        private sealed class ActiveCraftSeat : ICommandCentreSource, ISitrepUplink
        {
            private string? _craft;

            /// <summary>Whether the active craft has a path home.</summary>
            public bool HomeInReach { get; set; } = true;

            /// <summary>The delay from the active craft to home.</summary>
            public double HomeDelay { get; set; } = Delay;

            /// <summary>Another crewed craft, one <see cref="Delay"/> from the active one, or null for none.</summary>
            public string? AlsoCrewed { get; set; }

            /// <summary>Whether the active craft's own delays are noted each tick, as the game's contact plan notes them.</summary>
            public bool NotesTheCraft { get; set; }

            /// <summary>Another craft, noted each tick and with no path to any centre, or null for none.</summary>
            public string? AlsoDark { get; set; }

            /// <summary>The craft in the world while none is active.</summary>
            public string[] InOrbit { get; set; } = Array.Empty<string>();

            public string ProviderId => "active-craft-seat-test";

            public UplinkManifest Manifest { get; } = new UplinkManifest { Id = "active-craft-seat-test", Version = "1.0.0" };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public KspSnapshot InTheSameFrameAs(KspSnapshot snapshot)
            {
                _craft = VesselViewProvider.TryGetActiveVesselId(snapshot);
                return snapshot;
            }

            public IEnumerable<ICommandCentre> Enumerate()
            {
                if (_craft != null)
                {
                    yield return new Places.Place("vessel:" + _craft, CommandCentreKind.CrewedVessel);
                }
            }

            public void Register(IUplinkHost host) => host.AddSampledSource(
                _ => (Craft: _craft, HomeInReach, HomeDelay, InOrbit, AlsoCrewed),
                captured =>
                {
                    var (craft, homeInReach, homeDelay, inOrbit, alsoCrewed) = ((string?, bool, double, string[], string?))captured!;
                    var active = new Dictionary<string, double>();
                    var fleet = inOrbit.Select(id => (Far, id, Delay)).ToList();
                    if (craft != null)
                    {
                        active["vessel:" + craft] = 0.0;
                        active[Near] = 0.0;
                        fleet = new List<(string, string, double)> { ("vessel:" + craft, craft, 0.0) };
                        if (homeInReach)
                        {
                            active[Far] = homeDelay;
                            fleet.Add((Far, craft, homeDelay));
                        }
                        if (alsoCrewed != null)
                        {
                            active["vessel:" + alsoCrewed] = Delay;
                            fleet.Add(("vessel:" + alsoCrewed, craft, Delay));
                        }
                    }
                    if (alsoCrewed != null)
                    {
                        fleet.Add(("vessel:" + alsoCrewed, alsoCrewed, 0.0));
                    }
                    host.SetActiveVesselDelays(active);
                    ((ICommandReachWriter)host).SetAuthorityDelays(fleet);
                    foreach (var (noted, connected) in new[] { (NotesTheCraft ? craft : null, homeInReach), (AlsoDark, false) })
                    {
                        if (noted != null)
                        {
                            host.SetVesselConnectivity(noted, connected);
                            ((Comms.ICraftStateHost)host).NoteCraftPresent(noted, host.NowUt());
                        }
                    }
                });
        }

        /// <summary>The active craft's link reports, each holding the instant it was made, and silent once the craft is destroyed.</summary>
        private sealed class LinkReports : ISitrepUplink
        {
            public static readonly string[] Topics = { "comms.connectivity", "comms.control", "comms.link" };

            public UplinkHealth Health() => UplinkHealth.Healthy;

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "delayed-loss-link-test",
                Version = "1.0.0",
                Channels = Topics.Select(topic => new ChannelDeclaration
                {
                    Kind = SampleKind.Discrete,
                    Topic = topic,
                    Delivery = Delivery.LossyLatest,
                    Emission = new EmissionPolicy(keyframeIntervalUt: 30, quantum: EmissionQuantum.Absolute(0)),
                    Delay = DelayRole.Delayed,
                    FollowsActiveCraft = topic == "comms.link",
                }).ToList(),
            };

            public void Register(IUplinkHost host)
            {
                var publishers = Topics.Select(host.Publisher).ToList();
                host.AddSampledSource(
                    snapshot => snapshot != null && snapshot.Values.ContainsKey("vessel") ? snapshot.Ut : null,
                    captured =>
                    {
                        if (captured is double ut)
                        {
                            publishers.ForEach(publisher => publisher.Publish(ut, ut));
                        }
                    });
            }
        }

        private sealed class Up : ISitrepUplink
        {
            public IChannelPublisher? Ended { get; private set; }

            public UplinkHealth Health() => UplinkHealth.Healthy;

            private static ChannelDeclaration Channel(string topic, double keyframe) => new ChannelDeclaration
            {
                Kind = SampleKind.Continuous,
                Topic = topic,
                Delivery = Delivery.LossyLatest,
                Emission = new EmissionPolicy(keyframeIntervalUt: keyframe, quantum: EmissionQuantum.Absolute(0)),
                Delay = DelayRole.Delayed,
                Recordable = true,
            };

            public UplinkManifest Manifest { get; } = new UplinkManifest
            {
                Id = "delayed-loss-test",
                Version = "1.0.0",
                Channels = new List<ChannelDeclaration>
                {
                    Channel(Following, 1000), Channel(Identity, 1000), Channel(Plain, 1000),
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Event,
                        Topic = FlightTopics.EndedTopic,
                        Delivery = Delivery.ReliableOrdered,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 3600, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.Delayed,
                    },
                    new ChannelDeclaration
                    {
                        Kind = SampleKind.Discrete,
                        Topic = ActiveVessel,
                        Delivery = Delivery.LossyLatest,
                        Emission = new EmissionPolicy(keyframeIntervalUt: 1000, quantum: EmissionQuantum.Absolute(0)),
                        Delay = DelayRole.TrueNow,
                    },
                },
            };

            private static object? Vessel(KspSnapshot? snapshot, string key) =>
                snapshot != null
                && snapshot.Values.TryGetValue("vessel", out var vessel)
                && vessel is Dictionary<string, object?> entry
                && entry.TryGetValue(key, out var value)
                    ? value
                    : null;

            public void Register(IUplinkHost host)
            {
                Ended = host.Publisher(FlightTopics.EndedTopic);
                host.AddChannelSource(Following, s => Vessel(s, "reading"));
                host.AddChannelSource(Plain, s => Vessel(s, "reading"));
                host.AddChannelSource(Identity, s => Vessel(s, "identity") is Dictionary<string, object?> id ? id["name"] : null);
                host.AddChannelSource(ActiveVessel, s => s != null && s.Values.TryGetValue("activeVessel", out var active) && active != null ? Craft : null);
                ((ICraftLaneHost)host).FollowActiveCraft(Following);
                ((ICraftLaneHost)host).FollowActiveCraft(Identity);
                host.SetSignalDelaySource(s => new CommsDelay
                {
                    OneWaySeconds = s != null && s.Values.TryGetValue("delay", out var raw) && raw != null ? Convert.ToDouble(raw) : (double?)null,
                    Source = CommsDelaySource.SignalDelay,
                });
                host.SetConnectivitySource(s => s != null && s.Values.TryGetValue("connected", out var raw) && raw != null ? Convert.ToBoolean(raw) : (bool?)null);
            }
        }
    }
}
