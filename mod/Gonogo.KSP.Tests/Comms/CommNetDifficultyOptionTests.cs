using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using CommNet;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// The CommNet difficulty option and everything gonogo hangs off it.
    ///
    /// <para><b>What cannot be reached here, stated plainly.</b> The live read
    /// itself, <c>CommsModelPresence.Present</c>, cannot be exercised with the
    /// option on in any headless process. It goes through
    /// <c>HighLogic.CurrentGame</c>, which is a static property over the
    /// <c>HighLogic</c> MonoBehaviour singleton: its getter returns null and
    /// its setter silently no-ops whenever <c>HighLogic.fetch</c> is null, and
    /// fetch is a Unity object whose implicit bool is false for anything not
    /// actually in a scene, so an uninitialised stand-in does not satisfy it
    /// either. Constructing the save is not the obstacle (a <c>Game</c> can be
    /// assembled, see the scope below); reaching the singleton is. So the
    /// option-on path is pinned against the shipped binary instead, below, and
    /// the composition on top of it is driven through the probe seam.</para>
    ///
    /// <para>The composition that needs a live <c>Vessel</c> (CommNetBackend
    /// reading FlightGlobals) is covered from the other side in
    /// <c>Sitrep.Host.IntegrationTests.CommNetDisabledFreezeTests</c>, which
    /// drives the real reveal gate over a backend behaving exactly as stock's
    /// does once <c>CommNetScenario</c> has destroyed itself.</para>
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class CommNetDifficultyOptionTests
    {
        /// <summary>
        /// The transcription pin, generated from Assembly-CSharp rather than
        /// copied out of it: stock's own <c>CommNetScenario.CommNetEnabled</c>
        /// is walked at the IL level and the field it loads is compared to the
        /// one <c>CommsModelPresence.Present</c> reads. A hand-written
        /// assertion that the name is "EnableCommNet" would agree with itself
        /// forever; this disagrees the moment KSP moves the flag.
        /// </summary>
        [Fact]
        public void GonogoReadsTheSameFieldStocksOwnCommNetEnabledReads()
        {
            var stockReads = FieldsReadBy(
                typeof(CommNetScenario).GetProperty(
                    nameof(CommNetScenario.CommNetEnabled),
                    BindingFlags.Public | BindingFlags.Static)!.GetGetMethod()!);

            var flag = Assert.Single(
                stockReads,
                f => f.DeclaringType == typeof(GameParameters.DifficultyParams));

            Assert.Equal("EnableCommNet", flag.Name);
            Assert.Equal(typeof(bool), flag.FieldType);

            // And it is reachable by the exact chain CommsModelPresence walks.
            // Compiling that walk is what proves the shape; this proves the
            // walk lands on the same field stock does.
            Assert.Equal(
                typeof(GameParameters.DifficultyParams),
                typeof(GameParameters).GetField(nameof(GameParameters.Difficulty))!.FieldType);
            Assert.Equal(
                typeof(GameParameters),
                typeof(Game).GetField(nameof(Game.Parameters))!.FieldType);
        }

        /// <summary>
        /// The fail-soft arm, and the one live path a headless process really
        /// does take: no save loaded reads as unknown, where stock's own
        /// accessor collapses it to false. Stock can afford that (nothing is
        /// flying at the main menu); gonogo cannot, because a false switches
        /// the delay off and declares every craft connected, and a null game is
        /// not evidence for either.
        /// </summary>
        [Fact]
        public void NoSaveLoaded_IsUnknownRatherThanNoCommsModel()
        {
            Assert.Null(HighLogic.CurrentGame);
            Assert.Null(CommsModelPresence.Present);
        }

        /// <summary>
        /// A save can be assembled headlessly even though it cannot be
        /// installed, so the option's own storage is exercised rather than
        /// assumed: it is a plain public bool on a plain class, and setting it
        /// is what a difficulty preset and the in-game difficulty dialog both
        /// do.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void TheOptionIsPlainPerSaveState(bool enabled)
        {
            var game = AssembleSave(enabled);

            Assert.Equal(enabled, game.Parameters.Difficulty.EnableCommNet);
        }

        /// <summary>
        /// The whole delay surface reads one accessor
        /// (<c>CommsCoreUplink.SignalDelayConfig</c>), so the option has to
        /// reach it: the reveal gate, comms.delay, every fleet vessel's
        /// signal delay, the command-centre pass and the currency deadline all
        /// cut together or the board is inconsistent with itself.
        /// </summary>
        [Fact]
        public void TheOptionOff_CutsTheDelayEverySurfaceReads()
        {
            WithDelayOn(() =>
            {
                CommsCoreUplink.ConfigureCommsModelProbe(() => true);
                Assert.True(CommsCoreUplink.SignalDelayConfig.Enabled);
                Assert.False(CommsCoreUplink.SignalDelayConfig.CutForNoCommsModel);

                CommsCoreUplink.ConfigureCommsModelProbe(() => false);
                Assert.False(CommsCoreUplink.SignalDelayConfig.Enabled);
                Assert.True(CommsCoreUplink.SignalDelayConfig.CutForNoCommsModel);

                // The authored config is untouched: the cut is a derivation for
                // as long as this save is loaded, never an edit that would
                // leave delay off on the next one.
                Assert.True(CommsCoreUplink.AuthoredSignalDelayConfig.Enabled);
            });
        }

        /// <summary>
        /// Unknown changes nothing, which is what keeps a pre-save tick (or a
        /// read that threw) from switching a real career's delay off.
        /// </summary>
        [Fact]
        public void AnUnknownOptionLeavesTheDelayAlone()
        {
            WithDelayOn(() =>
            {
                CommsCoreUplink.ConfigureCommsModelProbe(() => null);

                Assert.True(CommsCoreUplink.SignalDelayConfig.Enabled);
            });
        }

        [Fact]
        public void AThrowingProbeLeavesTheDelayAlone()
        {
            WithDelayOn(() =>
            {
                CommsCoreUplink.ConfigureCommsModelProbe(() => throw new InvalidOperationException("no game"));

                Assert.True(CommsCoreUplink.SignalDelayConfig.Enabled);
            });
        }

        /// <summary>
        /// The single seam every comms reader in the uplink goes through, so
        /// the reveal gate's connectivity source, the comms.* channels and the
        /// delay source cannot come to disagree about whether there is a link.
        ///
        /// <para>Driven against a backend standing in for stock's own once
        /// <c>CommNetScenario</c> has destroyed itself: disconnected, no
        /// control, empty path, forever. The reading it produces has to be
        /// connected, and a false is what froze every Delayed channel for the
        /// session.</para>
        /// </summary>
        [Fact]
        public void TheOptionOff_TurnsADeadCommNetGraphIntoAConnectedReading()
        {
            var uplink = RegisteredUplink(new DeadGraphBackend());

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            try
            {
                // Baseline: with a comms model, the dead graph is read
                // literally and reports a craft with no link home. That is
                // correct for a real blackout, and it is what a save with the
                // option off was getting for the whole session.
                Assert.False(uplink.ElectedBackend()!.Connectivity().Connected);

                CommsCoreUplink.ConfigureCommsModelProbe(() => false);
                var reading = uplink.ElectedBackend()!;
                Assert.True(reading.Connectivity().Connected);
                // And it stops blaming a connection that was never modelled.
                Assert.NotEqual("no connection to a command source", reading.ControlState().Reason);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
            }
        }

        /// <summary>
        /// The ground stations are the elected backend's own list, sent whether
        /// or not a craft is on screen, and a list that has not changed keeps the
        /// instance already published so the emitter sends nothing for it.
        /// </summary>
        [Fact]
        public void GroundStationsFollowTheElectedBackend_AndAnUnchangedListKeepsItsInstance()
        {
            var backend = new DeadGraphBackend();
            backend.Stations.Add(new CommsGroundStation
            {
                Id = "Kerbal Space Center",
                Name = "Kerbal Space Center",
                BodyName = "Kerbin",
                Latitude = -0.0972,
                Longitude = -74.5577,
            });
            var uplink = RegisteredUplink(backend);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            try
            {
                var first = uplink.GroundStationsFor(backend);
                Assert.Equal("Kerbin", Assert.Single(first.Stations).BodyName);

                backend.Stations = new List<CommsGroundStation>
                {
                    new CommsGroundStation { Id = "Kerbal Space Center", Name = "Kerbal Space Center", BodyName = "Kerbin", Latitude = -0.0972, Longitude = -74.5577 },
                };
                Assert.Same(first, uplink.GroundStationsFor(backend));

                backend.Stations = new List<CommsGroundStation>
                {
                    new CommsGroundStation { Id = "Kerbal Space Center", Name = "Kerbal Space Center", BodyName = "Kerbin", Latitude = -0.0972, Longitude = -74.0 },
                };
                var moved = uplink.GroundStationsFor(backend);
                Assert.NotSame(first, moved);
                Assert.Equal(-74.0, moved.Stations[0].Longitude);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
            }
        }

#if !KSP_UI_ABSENT
        /// <summary>
        /// A link report is about a craft. With none on screen (an editor)
        /// connectivity and the link say nothing is reported, rather than
        /// keeping the last craft's link or reporting one the no-comms-model
        /// wrapper would call connected. Control says it is not known, and the
        /// occlusion rule, which is about the bodies, still goes out.
        /// </summary>
        [Fact]
        public void WithNoCraftOnScreen_NoLinkIsReported_AndOcclusionStillIs()
        {
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(new DeadGraphBackend(), host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => false);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => null);
            try
            {
                uplink.HandleOnCourier(uplink.CaptureOnMain(new KspSnapshot { Ut = 100.0 }));

                Assert.Equal(
                    new[] { CommsCoreUplink.OcclusionTopic, CommsCoreUplink.GroundStationsTopic, CommsCoreUplink.ConnectivityTopic, CommsCoreUplink.ControlTopic, CommsCoreUplink.LinkTopic },
                    host.Published);
                AssertUnreported(host);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }
#endif

        /// <summary>
        /// The reveal gate treats a disconnected reading as a blackout and
        /// freezes every Delayed channel, so a read of "no craft" must not be
        /// one. A flight reverted to the editor ends there, and its
        /// <c>flight.ended</c> is held until a launch reloads the game and
        /// drops it.
        /// </summary>
        [Fact]
        public void WithNoCraftOnScreen_TheGateIsGivenNoConnectivityRatherThanADisconnect()
        {
            var uplink = RegisteredUplink(new DeadGraphBackend());

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => null);
            try
            {
                Assert.False(uplink.ElectedBackend()!.Connectivity().Connected);
                Assert.Null(uplink.ComputeConnectedOnMain(null));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// The delay the gate is handed, through the same composition: a known
        /// zero naming its own reason, not the null a craft with no measurable
        /// path reports.
        /// </summary>
        [Fact]
        public void TheOptionOff_HandsTheGateAKnownZeroRatherThanAnUnmeasurableDelay()
        {
            var uplink = RegisteredUplink(new DeadGraphBackend());

            WithDelayOn(() =>
            {
                CommsCoreUplink.ConfigureCommsModelProbe(() => true);
                var blackout = uplink.ComputeDelayOnMain(null);
                Assert.Null(blackout!.OneWaySeconds);
                Assert.Equal(CommsDelaySource.None, blackout.Source);

                CommsCoreUplink.ConfigureCommsModelProbe(() => false);
                var noModel = uplink.ComputeDelayOnMain(null);
                Assert.Equal(0.0, noModel!.OneWaySeconds);
                Assert.Equal(CommsDelaySource.NoCommsModel, noModel.Source);
            });
        }

        /// <summary>
        /// The per-vessel half. Every fleet craft keys its own reveal gate on
        /// its own connectivity, so a fleet read that still walked the dead
        /// CommNet graph would freeze each craft's <c>fleet.&lt;guid&gt;.*</c>
        /// individually even with the active vessel's gate open.
        ///
        /// <para>Read off the shipped source, because the value cannot be
        /// reached: <c>ReadVessel</c> takes a live <c>Vessel</c>, which is a
        /// MonoBehaviour, and a stand-in built without a scene compares equal
        /// to null through Unity's own operator, so it takes the no-craft arm
        /// rather than the one under test. What is checkable is that the cut
        /// happens before the CommNet walk, which is the whole of the wiring:
        /// the walk answers disconnected for every craft on such a save, so a
        /// cut placed after it would never be reached.</para>
        /// </summary>
        [Fact]
        public void TheOptionOff_CutsTheFleetReadBeforeItWalksTheCommNetGraph()
        {
            var source = CurrencyDelay.CurrencyDelaySourceText.ReadRelative("FleetCommsReader.cs");

            var cut = source.IndexOf("CutForNoCommsModel", StringComparison.Ordinal);
            var walk = source.IndexOf("vessel.connection", StringComparison.Ordinal);

            Assert.True(cut >= 0, "FleetCommsReader no longer consults the no-comms-model cut at all");
            Assert.True(walk >= 0, "FleetCommsReader no longer walks vessel.connection: this pin needs rewriting");
            Assert.True(cut < walk, "the no-comms-model cut must come before the CommNet walk, which answers disconnected for every craft on such a save");
        }

        [Fact]
        public void TheOptionOff_SaysSoInHealthRatherThanReportingAnUnqualifiedHealthyLink()
        {
            var uplink = RegisteredUplink(new DeadGraphBackend());

            CommsCoreUplink.ConfigureCommsModelProbe(() => false);
            try
            {
                var health = uplink.Health();

                Assert.Equal(UplinkHealthState.Healthy, health.State);
                Assert.Contains("CommNet off", health.Detail);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
            }
        }

        /// <summary>
        /// A <see cref="CommsCoreUplink"/> whose capability has been declared
        /// and resolved, so <see cref="CommsElection.Elected"/> hands back the
        /// vanilla CommNetBackend, and whose kernel is bound: the same two
        /// steps <c>GonogoAddon</c> performs, against a host that records
        /// nothing.
        /// </summary>
        /// <param name="backend">
        /// Elected in place of the vanilla CommNetBackend, whose every read
        /// goes through FlightGlobals and whose own fail-soft cannot survive a
        /// headless process (its <c>Debug.LogWarning</c> throws a
        /// SecurityException with no Unity player behind it). What stands in
        /// for it is what stock's object graph actually reports on such a save.
        /// </param>
        /// <summary>
        /// The splashed probe from the rig: the backend's flag reads disconnected
        /// while its control path runs from the craft to the home centre over a
        /// live hop (strength 1, as recorded). The gate and the channel must agree
        /// with the path, and a path that reaches nowhere is still a disconnect.
        /// </summary>
        [Fact]
        public void APathReachingHome_IsALinkWhateverTheBackendFlagSays()
        {
            var craft = UnityStandIns.Craft(Guid.NewGuid());
            var backend = new DeadGraphBackend
            {
                Hops =
                {
                    new CommsHop
                    {
                        From = "41f7fe02-334f-403b-878c-e223c7cf54b0",
                        To = "Kerbal Space Center",
                        ToIsHome = true,
                        Kind = CommsHopKind.Home,
                        DistanceMeters = 7028.64,
                    },
                },
            };
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(backend, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => craft);
            try
            {
                Assert.True(uplink.ComputeConnectedOnMain(new KspSnapshot { Ut = 500.0 }));

                backend.Hops.Clear();
                Assert.False(uplink.ComputeConnectedOnMain(new KspSnapshot { Ut = 501.0 }));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// A screen opened later is owed the link reports already crossing to it, so
        /// the link is read with nobody subscribed, and once only while somebody is.
        /// </summary>
        [Fact]
        public void TheLinkIsReadWithNoScreenOpenAndNotTwiceWithOne()
        {
            var craft = UnityStandIns.Craft(Guid.NewGuid());
            var backend = new DeadGraphBackend { Connected = true };
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(backend, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => craft);
            try
            {
                uplink.HandleOnCourier(uplink.CaptureUnwatchedOnMain(new KspSnapshot { Ut = 100.0 }));
                Assert.Contains(CommsCoreUplink.LinkTopic, host.Published);

                host.Subscribed = CommsCoreUplink.LinkTopic;
                Assert.Null(uplink.CaptureUnwatchedOnMain(new KspSnapshot { Ut = 101.0 }));

                host.Subscribed = null;
                CommsCoreUplink.ConfigureActiveVesselProbe(() => null);
                Assert.Null(uplink.CaptureUnwatchedOnMain(new KspSnapshot { Ut = 102.0 }));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// Before the first real reading of a craft its connectivity is unknown:
        /// the gate is given no answer (it keeps its last state) and the channels
        /// say nothing is reported, until the craft reads connected or the
        /// window passes.
        /// </summary>
        [Fact]
        public void AFirstDisconnectedReadOfACraft_IsUnknownRatherThanALoss()
        {
            var craft = UnityStandIns.Craft(Guid.NewGuid());
            var backend = new DeadGraphBackend();
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(backend, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => craft);
            try
            {
                var first = new KspSnapshot { Ut = 100.0 };
                Assert.Null(uplink.ComputeConnectedOnMain(first));
                uplink.HandleOnCourier(uplink.CaptureOnMain(first));
                AssertUnreported(host);

                backend.Connected = true;
                Assert.True(uplink.ComputeConnectedOnMain(new KspSnapshot { Ut = 100.5 }));

                // A loss once the craft has been read connected is a loss at once.
                backend.Connected = false;
                Assert.False(uplink.ComputeConnectedOnMain(new KspSnapshot { Ut = 101.0 }));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// A switch to another craft says nothing is known of its control until
        /// it is read, rather than leaving the previous craft's control level as
        /// the last thing sent.
        /// </summary>
        [Fact]
        public void ASwitchToAnotherCraft_ReplacesTheLastCraftsControlWithUnknown()
        {
            var first = UnityStandIns.Craft(Guid.NewGuid());
            var second = UnityStandIns.Craft(Guid.NewGuid());
            var active = first;
            var backend = new DeadGraphBackend { Connected = true };
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(backend, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => active);
            try
            {
                uplink.HandleOnCourier(uplink.CaptureOnMain(new KspSnapshot { Ut = 100.0 }));
                Assert.Equal(
                    CommsControlStateKind.None,
                    Assert.IsType<CommsControl>(host.Last(CommsCoreUplink.ControlTopic)).Level);

                active = second;
                backend.Connected = false;
                uplink.HandleOnCourier(uplink.CaptureOnMain(new KspSnapshot { Ut = 101.0 }));

                AssertUnreported(host);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// A switch to a craft out of physics range reloads the scene, and the game
        /// solves the craft's path a moment after it stands. The craft's link has
        /// been reported before, and a path still being solved is no news of it.
        /// </summary>
        [Fact]
        public void ACraftWhoseLinkIsKnown_KeepsItsLastReportUntilTheGameHasSolvedItsPath()
        {
            WithTwoCraft((uplink, host, backend, fly) =>
            {
                fly(0);
                Say(uplink, 277700.0);
                fly(1);
                Say(uplink, 277703.5);

                fly(0);
                backend.Connected = false;
                host.Payloads.Clear();
                Say(uplink, 277909.02);
                Say(uplink, 277909.2);
                Assert.Empty(LinksSaid(host));

                backend.Connected = true;
                Say(uplink, 277909.42);
                Assert.Equal(new bool?[] { true }, LinksSaid(host));
            });
        }

        /// <summary>A craft that has never been flown has been reporting from its own lane all along.</summary>
        [Fact]
        public void ACraftNeverFlown_KeepsTheLinkItsLaneLastReportedUntilTheGameHasSolvedItsPath()
        {
            var craft = Guid.NewGuid();
            var host = new NoOpUplinkHost(new Kernel());
            var backend = new DeadGraphBackend();
            var uplink = RegisteredUplink(backend, host);
            uplink.LinkReports.Note(craft.ToString(), 277680.0);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            var active = UnityStandIns.Craft(craft);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => active);
            try
            {
                Say(uplink, 277708.0);
                Assert.Empty(LinksSaid(host));

                backend.Connected = true;
                Say(uplink, 277708.4);
                Assert.Equal(new bool?[] { true }, LinksSaid(host));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        [Fact]
        public void ACraftWhoseLinkIsKnown_IsStillReportedLostWhenItHasNoRoute()
        {
            WithTwoCraft((uplink, host, backend, fly) =>
            {
                fly(0);
                Say(uplink, 100.0);
                fly(1);
                Say(uplink, 101.0);

                fly(0);
                backend.Connected = false;
                host.Payloads.Clear();
                Say(uplink, 200.0);
                Say(uplink, 200.0 + ConnectivitySettle.WindowSeconds + 0.1);
                Assert.Equal(new bool?[] { false }, LinksSaid(host));
            });
        }

        /// <summary>A report made after the moment a quickload went back to is no report of the loaded game's.</summary>
        [Fact]
        public void AfterAQuickloadToAnEarlierMoment_TheLinkIsUnreportedUntilItIsSolved()
        {
            WithTwoCraft((uplink, host, backend, fly) =>
            {
                fly(0);
                Say(uplink, 200.0);
                fly(1);

                backend.Connected = false;
                fly(0);
                host.Payloads.Clear();
                Say(uplink, 150.0);
                Say(uplink, 150.2);
                Assert.Equal(new bool?[] { null, null }, LinksSaid(host));
            });
        }

        private static void Say(CommsCoreUplink uplink, double ut) =>
            uplink.HandleOnCourier(uplink.CaptureOnMain(new KspSnapshot { Ut = ut }));

        private static bool?[] LinksSaid(NoOpUplinkHost host) =>
            host.Payloads
                .Where(p => p.Topic == CommsCoreUplink.LinkTopic)
                .Select(p => Assert.IsType<CommsLink>(p.Payload).Connected)
                .ToArray();

        /// <summary>Two craft, each a new object every time it is flown, as a scene load makes them.</summary>
        private static void WithTwoCraft(Action<CommsCoreUplink, NoOpUplinkHost, DeadGraphBackend, Action<int>> body)
        {
            var ids = new[] { Guid.NewGuid(), Guid.NewGuid() };
            var active = UnityStandIns.Craft(ids[0]);
            var backend = new DeadGraphBackend { Connected = true };
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(backend, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => active);
            try
            {
                body(uplink, host, backend, craft => active = UnityStandIns.Craft(ids[craft]));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// The space centre has no craft, whatever the game still holds as its
        /// active vessel from the flight before. The channels say nothing is
        /// reported, so a screen that connects there has a reading to show.
        /// </summary>
        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void OutsideFlight_ALeftoverActiveVesselStillLeavesAReport(bool destroyed)
        {
            var leftover = destroyed ? null : UnityStandIns.Craft(Guid.NewGuid());
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(new DeadGraphBackend { Connected = true }, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => leftover, () => destroyed, inFlight: () => false);
            try
            {
                uplink.HandleOnCourier(uplink.CaptureOnMain(new KspSnapshot { Ut = 100.0 }));

                AssertUnreported(host);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        /// <summary>
        /// The game drops a destroyed craft, so no later tick can read it. A link
        /// already reported down goes on being reported, for as long as the flight lasts.
        /// </summary>
        [Fact]
        public void ADestroyedCraftReportedOutOfContact_GoesOnBeingReportedDown()
        {
            WithDestroyableCraft(connected: false, (uplink, host, destroy) =>
            {
                Say(uplink, 100.0);
                Say(uplink, 200.0);
                Assert.False(LinksSaid(host).Last());
                destroy();
                host.Payloads.Clear();

                Say(uplink, 230.0);
                Say(uplink, 800.0);

                Assert.Equal(new bool?[] { false, false }, LinksSaid(host));
                Assert.All(host.Payloads, p => Assert.Equal(CommsCoreUplink.LinkTopic, p.Topic));
            });
        }

        /// <summary>A craft destroyed in contact has not been reported down, and repeating "up" would report it alive.</summary>
        [Fact]
        public void ADestroyedCraftReportedInContact_IsNotReportedAgain()
        {
            WithDestroyableCraft(connected: true, (uplink, host, destroy) =>
            {
                Say(uplink, 100.0);
                Assert.True(LinksSaid(host).Last());
                destroy();
                host.Payloads.Clear();

                Say(uplink, 130.0);

                Assert.Empty(host.Payloads);
            });
        }

        private static void WithDestroyableCraft(bool connected, Action<CommsCoreUplink, NoOpUplinkHost, Action> body)
        {
            var craft = UnityStandIns.Craft(Guid.NewGuid());
            var destroyed = false;
            var host = new NoOpUplinkHost(new Kernel());
            var uplink = RegisteredUplink(new DeadGraphBackend { Connected = connected }, host);

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => destroyed ? null : craft, () => destroyed);
            try
            {
                body(uplink, host, () => destroyed = true);
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        private static void AssertUnreported(NoOpUplinkHost host)
        {
            var connectivity = Assert.IsType<CommsConnectivity>(host.Last(CommsCoreUplink.ConnectivityTopic));
            Assert.Null(connectivity.Connected);
            Assert.Equal(CommsControlSource.Unknown, connectivity.ControlSource);
            Assert.False(connectivity.HasLocalControl);
            Assert.Null(Assert.IsType<CommsLink>(host.Last(CommsCoreUplink.LinkTopic)).Connected);
            var control = Assert.IsType<CommsControl>(host.Last(CommsCoreUplink.ControlTopic));
            Assert.Equal(CommsControlStateKind.Unknown, control.Level);
            Assert.Null(control.Reason);
        }

        /// <summary>A craft that is never read connected is a loss once the window has passed.</summary>
        [Fact]
        public void ACraftThatStaysDisconnected_IsALossAfterTheWindow()
        {
            var craft = UnityStandIns.Craft(Guid.NewGuid());
            var uplink = RegisteredUplink(new DeadGraphBackend());

            CommsCoreUplink.ConfigureCommsModelProbe(() => true);
            CommsCoreUplink.ConfigureActiveVesselProbe(() => craft);
            try
            {
                Assert.Null(uplink.ComputeConnectedOnMain(new KspSnapshot { Ut = 100.0 }));
                Assert.False(uplink.ComputeConnectedOnMain(new KspSnapshot { Ut = 100.0 + ConnectivitySettle.WindowSeconds + 0.1 }));
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }

        private static CommsCoreUplink RegisteredUplink(ICommsBackend backend) =>
            RegisteredUplink(backend, new NoOpUplinkHost(new Kernel()));

        private static CommsCoreUplink RegisteredUplink(ICommsBackend backend, NoOpUplinkHost host)
        {
            var uplink = new CommsCoreUplink();
            var kernel = host.Kernel;
            uplink.DeclareCapabilities(kernel);
            kernel.RegisterProvider(new ProviderRegistration
            {
                Capability = CommsElection.CapabilityId,
                Id = backend.ProviderId,
                Priority = 10.0,
                Factory = _ => backend,
            });
            kernel.Resolve(new ResolveOptions { KernelVersion = "2.2.0" });
            uplink.Register(host);
            return uplink;
        }

        /// <summary>
        /// What stock's own object graph reports once the CommNet difficulty
        /// option is off: <c>CommNetScenario.OnAwake</c> destroys itself, so no
        /// <c>CommNetNetwork</c> is ever built, no vessel's <c>IsConnected</c>
        /// is ever assigned, and every <c>ControlPath</c> stays empty for the
        /// whole session. Not a pessimistic stand-in, the actual readings.
        /// </summary>
        private sealed class DeadGraphBackend : ICommsBackend, ICommsGroundStations
        {
            internal List<CommsGroundStation> Stations = new List<CommsGroundStation>();

            public IReadOnlyList<CommsGroundStation> GroundStations() => Stations;

        public bool? StillCarriesTo(object? vessel, string nodeId) => null;
            public string ProviderId => "commnet";

            internal bool Connected;

            internal List<CommsHop> Hops = new List<CommsHop>();

            public CommsConnectivity Connectivity() => new CommsConnectivity
            {
                Connected = Connected,
                ControlSource = Connected ? CommsControlSource.Full : CommsControlSource.None,
                HasLocalControl = false,
            };

            public CommsSignal Signal() => new CommsSignal { Strength = 0.0 };

            public CommsControl ControlState() => new CommsControl
            {
                Level = CommsControlStateKind.None,
                Reason = "no connection to a command source",
            };

            public CommsPath Path(object? vessel) => new CommsPath { Hops = Hops };

            public CommsNetwork Network(object? vessel) => new CommsNetwork();

            public ICommsOcclusionModel OcclusionModel() => CommsOcclusionModels.Unknown;

            public ICommsDegradeModel DegradeModel() => CommsDegradeModels.Unknown;

            // The graph is dead, so there is no route, nothing rated the pair,
            // and no path terminated anywhere. Three nulls and an Unknown, which
            // is what a backend that cannot answer is contractually required to
            // say rather than guessing.
            public IReadOnlyList<CommsRouteHop>? RouteBetween(CommsNodeHandle? from, CommsNodeHandle? to) => null;

            public ICommsReachModel ReachModel(CommsNodeHandle? from, CommsNodeHandle? to) => CommsReachModels.Unknown;

            public CommsNodeHandle? ControlPathTerminus(object? vessel) => null;
        }

        /// <summary>
        /// Accepts every registration <see cref="CommsCoreUplink.Register"/>
        /// makes and remembers none of them: what these cases read is the
        /// uplink's own capture closures afterwards, not what it handed over.
        /// The members it does not owe throw, so a registration that starts
        /// depending on one fails loudly rather than on a guessed default.
        /// </summary>
        private sealed class NoOpUplinkHost : IUplinkHost
        {

        public void SetPathBreakSource(Func<KspSnapshot?, double, IReadOnlyList<PathBreak>?> computeOnMainThread) { }

            public IDisposable RegisterDelayModifier(double factor, string reason) => throw new NotSupportedException();

            internal NoOpUplinkHost(Kernel kernel) => Kernel = kernel;

            public Kernel Kernel { get; }

            internal List<string> Published { get; } = new List<string>();

            /// <summary>Every payload published, with its topic, in order.</summary>
            internal List<(string Topic, object? Payload)> Payloads { get; } = new List<(string Topic, object? Payload)>();

            /// <summary>The last payload published on <paramref name="topic"/>, or null when none was.</summary>
            internal object? Last(string topic) => Payloads.LastOrDefault(p => p.Topic == topic).Payload;

            public IChannelPublisher Publisher(string topic) => new RecordingPublisher(topic, Published, Payloads);

            public void AddSampledSource(Func<KspSnapshot?, object?> captureOnMainThread, Action<object?> handleOffMainThread)
            {
            }

            public void AddSampledSource(Func<KspSnapshot?, object?> captureOnMainThread, Action<object?> handleOffMainThread, params string[] subscriptionTopicPrefixes)
            {
            }

            public void AddCommandHandler<TArgs, TResult>(string command, Func<TArgs, TResult> handler)
            {
            }

            public void SetSignalDelaySource(Func<KspSnapshot?, CommsDelay?> computeOnMainThread)
            {
            }

            public void SetConnectivitySource(Func<KspSnapshot?, bool?> computeOnMainThread)
            {
            }

            public IDynamicChannelSource RegisterDynamicNamespace(string prefix, ChannelDeclaration template) =>
                new NullDynamicSource();

            public double NowUt() => 0.0;

            public void Log(UplinkLogLevel level, string tag, string message) { }
            public void AddSampler(ISnapshotSampler sampler) => throw new NotSupportedException();
            public void AddChannelSource(string topic, Func<KspSnapshot?, object?> map) => throw new NotSupportedException();
            public string? Subscribed;
            public bool IsAnyTopicSubscribed(string topicPrefix) => Subscribed != null && Subscribed.StartsWith(topicPrefix, StringComparison.Ordinal);

            public void RequestSample() => throw new NotSupportedException();
            public IDisposable HoldRate(string topic, double samplesPerSecond) => throw new NotSupportedException();
            public void AddVantageCommandHandler<TArgs, TResult>(string command, Func<TArgs, string, TResult> handler) => throw new NotSupportedException();
            public void AddSessionCommandHandler<TArgs, TResult>(string command, Func<TArgs, CommandOrigin, TResult> handler) => throw new NotSupportedException();
            public void AddGateEvaluator(ICommandGateEvaluator evaluator) => throw new NotSupportedException();
            public void AddCommandRequirement(string command, CommandRequirement requirement) => throw new NotSupportedException();
            public void SetVesselDelay(string vesselId, double oneWaySeconds) => throw new NotSupportedException();
            public void SetCentreDelay(string fromCentreId, string toCentreId, double oneWaySeconds) => throw new NotSupportedException();
            public void SetHomeCommandDelays(IReadOnlyDictionary<string, double> oneWaySecondsByCentre) => throw new NotSupportedException();
            public void SetActiveVesselDelays(IReadOnlyDictionary<string, double> oneWaySecondsByCentre) => throw new NotSupportedException();
            public void SetVesselConnectivity(string vesselId, bool connected) => throw new NotSupportedException();
            public void SetAvailability(Availability availability) => throw new NotSupportedException();
            public void ForceKeyframe(string topic) => throw new NotSupportedException();
            public void ResetChannelBirth(IEnumerable<string> topics) => throw new NotSupportedException();

            private sealed class RecordingPublisher : IChannelPublisher
            {
                private readonly string _topic;
                private readonly List<string> _published;
                private readonly List<(string Topic, object? Payload)> _payloads;

                internal RecordingPublisher(string topic, List<string> published, List<(string Topic, object? Payload)> payloads)
                {
                    _topic = topic;
                    _published = published;
                    _payloads = payloads;
                }

                public void Publish(object? payload, double ut)
                {
                    _published.Add(_topic);
                    _payloads.Add((_topic, payload));
                }
            }

            private sealed class NullDynamicSource : IDynamicChannelSource
            {
                public IChannelPublisher Publisher(string subTopic) => new RecordingPublisher(subTopic, new List<string>(), new List<(string Topic, object? Payload)>());

                public void OnSubscribed(Action<string> callback)
                {
                }
            }
        }

        /// <summary>
        /// Every field an IL body loads, resolved through the declaring
        /// module's metadata. Enough for the one question here (which storage
        /// does stock's accessor actually read), and deliberately not a general
        /// disassembler: it walks the single-byte opcodes it needs and skips
        /// the rest by operand width.
        /// </summary>
        private static IReadOnlyList<FieldInfo> FieldsReadBy(MethodInfo method)
        {
            var il = method.GetMethodBody()!.GetILAsByteArray()!;
            var module = method.Module;
            var read = new List<FieldInfo>();

            for (var i = 0; i < il.Length;)
            {
                var opcode = il[i];
                // 0x7B ldfld, 0x7E ldsfld: both take a 4-byte field token.
                if (opcode == 0x7B || opcode == 0x7E)
                {
                    var field = module.ResolveField(BitConverter.ToInt32(il, i + 1));
                    if (field != null)
                    {
                        read.Add(field);
                    }
                    i += 5;
                    continue;
                }
                // 0x45 switch: a 4-byte case count followed by that many
                // 4-byte targets. Present here because KSP ships obfuscated,
                // and its control-flow flattening puts a switch in the middle
                // of even a two-field property getter.
                if (opcode == 0x45)
                {
                    var cases = BitConverter.ToInt32(il, i + 1);
                    i += 5 + (4 * cases);
                    continue;
                }
                i += OperandWidth(opcode) + 1;
            }

            return read;
        }

        /// <summary>
        /// Operand width in bytes, for the opcodes this walk meets. Anything
        /// unlisted is treated as operand-free, which is true of the whole
        /// single-byte stack-manipulation range; a wider opcode misread that
        /// way desynchronises the walk and shows up as a resolve failure or a
        /// missing field rather than as a quiet pass, which is why the case
        /// this pin exists for asserts on exactly one field.
        /// </summary>
        private static int OperandWidth(byte opcode) => opcode switch
        {
            // ldarg.s / ldarga.s / starg.s / ldloc.s / ldloca.s / stloc.s, ldc.i4.s
            0x0E or 0x0F or 0x10 or 0x11 or 0x12 or 0x13 or 0x1F => 1,
            // the short-form branches
            >= 0x2B and <= 0x37 => 1,
            // ldc.i4 / ldc.r4, the long-form branches, calls and metadata tokens
            0x20 or 0x22 => 4,
            >= 0x38 and <= 0x44 => 4,
            0x28 or 0x29 or 0x6F or 0x70 or 0x71 or 0x72 or 0x73 or 0x74 or 0x75
                or 0x79 or 0x7B or 0x7C or 0x7D or 0x7E or 0x7F or 0x80 or 0x81
                or 0x8C or 0x8D or 0x8F or 0xA2 or 0xA3 or 0xA4 or 0xA5 or 0xC2
                or 0xC6 or 0xD0 => 4,
            // ldc.i8 / ldc.r8
            0x21 or 0x23 => 8,
            // the 0xFE prefix: a second opcode byte, and the two-byte forms
            // this walk can meet carry no further operand.
            0xFE => 1,
            _ => 0,
        };

        /// <summary>
        /// A save assembled rather than constructed. <c>new Game()</c> reaches
        /// GameDatabase, ExpansionsLoader and KerbalRoster and fires a
        /// GameEvent, none of which exist outside a running player, so the
        /// object is allocated uninitialised and given the one field this
        /// question needs. <c>GameParameters</c> itself is constructed for real
        /// (it is what owns <c>Difficulty</c>), which needs
        /// <c>AssemblyLoader.loadedAssemblies</c> to be a list rather than
        /// null: its static constructor scans every loaded assembly for custom
        /// parameter nodes, and an empty list is a scan that finds none.
        /// </summary>
        private static Game AssembleSave(bool enableCommNet)
        {
            AssemblyLoader.loadedAssemblies ??= new AssemblyLoader.LoadedAssembyList();

            var game = (Game)System.Runtime.CompilerServices.RuntimeHelpers
                .GetUninitializedObject(typeof(Game));
            game.Parameters = new GameParameters();
            game.Parameters.Difficulty.EnableCommNet = enableCommNet;
            return game;
        }

        /// <summary>
        /// The config and the model probe behind the shared delay
        /// accessor are all process statics, so a case that left any of them
        /// set would change the answer for whatever ran next.
        /// </summary>
        private static void WithDelayOn(Action body)
        {
            var authored = CommsCoreUplink.AuthoredSignalDelayConfig;
            try
            {
                CommsCoreUplink.ConfigureSignalDelay(new SignalDelayConfig
                {
                    Enabled = true,
                    LightSpeedScale = 1.0,
                });
                // No game in a test host, so no craft on screen to ask about.
                CommsCoreUplink.ConfigureActiveVesselProbe(() => null);
                body();
            }
            finally
            {
                CommsCoreUplink.ConfigureCommsModelProbe(null);
                CommsCoreUplink.ConfigureSignalDelay(authored);
                CommsCoreUplink.ConfigureActiveVesselProbe(null);
            }
        }
    }
}
