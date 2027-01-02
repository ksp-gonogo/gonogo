using System.Collections.Generic;
using System.Linq;
using Sitrep.Contract;
using Sitrep.Host.Alarms;
using Sitrep.Contract.Serialization;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Unit tests for <see cref="VesselViewProvider"/>'s four M1 core
    /// mappers against synthetic <c>Values["vessel"]</c> dicts shaped
    /// exactly like <c>Gonogo.KSP.KspHost.BuildVesselEntry</c>'s raw
    /// capture. Covers the wart-fixes (O-1/O-9/V-10/V-12/V-13), the
    /// three-typed-absence discipline (present -&gt; typed POCO; absent
    /// group -&gt; null field/channel, never a sentinel), subject
    /// provenance (<c>meta.source</c>), and the wire-adapter's real
    /// serialization path.
    /// </summary>
    [Collection("VesselViewProviderStatics")]
    public class VesselViewProviderTests
    {
        private const string VesselGuid = "11111111-2222-3333-4444-555555555555";

        // No active vessel -- every channel guards to null, not a sentinel.

        [Fact]
        public void AllFourChannelsReturnNullWhenSnapshotHasNoVesselKey()
        {
            var snapshot = new KspSnapshot { Ut = 100.0, Values = new Dictionary<string, object?>() };

            Assert.Null(VesselViewProvider.BuildIdentity(snapshot));
            Assert.Null(VesselViewProvider.BuildOrbit(snapshot));
            Assert.Null(VesselViewProvider.BuildOrbitTruth(snapshot));
            Assert.Null(VesselViewProvider.BuildFlight(snapshot));
            Assert.Null(VesselViewProvider.TryGetActiveVesselId(snapshot));
        }

        [Fact]
        public void AllFourChannelsReturnNullWhenIdentityGroupIsMissing()
        {
            // "vessel" key present but its "identity" sub-group failed to
            // build (KspHost.TryBuildGroup omits it on exception) -- no
            // subject id means no channel can be attributed.
            var snapshot = new KspSnapshot
            {
                Ut = 100.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?>
                    {
                        ["flight"] = new Dictionary<string, object?> { ["latitude"] = 1.0 },
                    },
                },
            };

            Assert.Null(VesselViewProvider.BuildIdentity(snapshot));
            Assert.Null(VesselViewProvider.BuildOrbit(snapshot));
            Assert.Null(VesselViewProvider.BuildOrbitTruth(snapshot));
            Assert.Null(VesselViewProvider.BuildFlight(snapshot));
        }


        [Fact]
        public void BuildIdentityMapsRawGroupToTypedRecordWithResolvedParentBodyIndexAndDerivedLaunchUt()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?>
                {
                    ["id"] = VesselGuid,
                    ["name"] = "Kerbal X",
                    ["vesselType"] = "Ship",
                    ["situation"] = "ORBITING",
                    ["parentBody"] = "Kerbin",
                },
                flight: new Dictionary<string, object?> { ["missionTime"] = 40.0 },
                bodies: KerbinAndMun());
            snapshot.Ut = 140.0;

            var identity = VesselViewProvider.BuildIdentity(snapshot);

            Assert.NotNull(identity);
            Assert.Equal(VesselGuid, identity!.VesselId);
            Assert.Equal("Kerbal X", identity.Name);
            Assert.Equal(VesselType.Ship, identity.VesselType);
            Assert.Equal(Situation.Orbiting, identity.Situation);
            Assert.Equal(1, identity.ParentBodyIndex); // Kerbin resolved to its bodies-list index
            Assert.Equal(100.0, identity.LaunchUt); // sampleUt(140) - missionTime(40)
            Assert.Equal("vessel:" + VesselGuid, identity.Meta.Source);
            // NOTE: no ValidAt assertion here (Fix C) -- PayloadMeta no
            // longer carries it at all; see the dedicated "payload meta is
            // slim" tests below for the positive/negative proof.
        }

        [Fact]
        public void BuildIdentityPrefersTheVesselsOwnLaunchTimeOverSampleUtMinusMissionTime()
        {
            // The two halves of Ut - missionTime are captured at different moments, so under
            // warp their difference wanders by seconds between samples; launchTime does not.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?>
                {
                    ["id"] = VesselGuid,
                    ["name"] = "commsat",
                    ["vesselType"] = "Relay",
                    ["situation"] = "ORBITING",
                    ["launchTime"] = 100.0,
                },
                flight: new Dictionary<string, object?> { ["missionTime"] = 38.0 },
                bodies: null);
            snapshot.Ut = 140.0;

            var identity = VesselViewProvider.BuildIdentity(snapshot);

            Assert.Equal(100.0, identity!.LaunchUt);
        }

        [Fact]
        public void BuildIdentitySendsNoLaunchUtForACraftStillOnThePad()
        {
            /*
             * KSP re-stamps launchTime to the current UT on every update in PRELAUNCH,
             * so either input would name "now". A launchUt that moves with the clock
             * makes viewUt - launchUt a positive mission time on the pad, which a
             * consumer reads as a launch.
             */
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?>
                {
                    ["id"] = VesselGuid,
                    ["name"] = "Muna 1",
                    ["vesselType"] = "Probe",
                    ["situation"] = "PRELAUNCH",
                    ["launchTime"] = 140.0,
                },
                flight: new Dictionary<string, object?> { ["missionTime"] = 0.0 },
                bodies: null);
            snapshot.Ut = 140.0;

            var identity = VesselViewProvider.BuildIdentity(snapshot);

            Assert.Equal(Situation.PreLaunch, identity!.Situation);
            Assert.Null(identity.LaunchUt);
        }

        [Fact]
        public void BuildIdentityLeavesParentBodyIndexAndLaunchUtNullWhenTheirInputsAreAbsent()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid, ["name"] = "EVA Kerbal", ["vesselType"] = "EVA", ["situation"] = "FLYING" },
                flight: null,
                bodies: null);

            var identity = VesselViewProvider.BuildIdentity(snapshot);

            Assert.NotNull(identity);
            Assert.Null(identity!.ParentBodyIndex); // no parentBody / no bodies list -> null, not -1
            Assert.Null(identity.LaunchUt); // no missionTime -> null, not 0
            Assert.Equal(VesselType.EVA, identity.VesselType);
            Assert.Equal(Situation.Flying, identity.Situation);
        }

        [Theory]
        [InlineData("LANDED", false, true)]
        [InlineData("SPLASHED", false, true)]
        [InlineData("PRELAUNCH", false, true)]
        [InlineData("SUB_ORBITAL", false, false)]
        [InlineData("SUB_ORBITAL", true, true)]
        [InlineData("SOME_FUTURE_SITUATION", false, null)]
        public void BuildIdentitySaysWhetherTheCraftIsOnTheGroundBesideTheGamesOwnSituation(string raw, bool bouncing, bool? expected)
        {
            var group = new Dictionary<string, object?> { ["id"] = VesselGuid, ["situation"] = raw };
            if (bouncing)
            {
                group[VesselViewProvider.BouncingKey] = true;
            }
            var snapshot = SnapshotWith(identity: group, flight: null, bodies: null);

            var identity = VesselViewProvider.BuildIdentity(snapshot)!;

            Assert.Equal(expected, identity.OnGround);
            Assert.Equal(SharedMappers.ParseSituation(raw), identity.Situation);
            Assert.Equal(expected, ((IDictionary<string, object?>)VesselViewProvider.BuildIdentityWire(snapshot)!)["onGround"]);
        }

        [Fact]
        public void BuildIdentityFallsBackToUnknownForUnrecognizedRawEnumStrings()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid, ["vesselType"] = "SomeFutureType", ["situation"] = "SOME_FUTURE_SITUATION" },
                flight: null,
                bodies: null);

            var identity = VesselViewProvider.BuildIdentity(snapshot);

            Assert.Equal(VesselType.Unknown, identity!.VesselType);
            Assert.Equal(Situation.Unknown, identity.Situation);
        }


        private static Dictionary<string, object?> RawOrbit(double ecc, object? timeToAp, object? timeToPe) =>
            new Dictionary<string, object?>
            {
                ["sma"] = ecc < 1.0 ? 700_000.0 : -700_000.0,
                ["ecc"] = ecc,
                ["inc"] = 5.0,
                ["lan"] = 10.0,
                ["argPe"] = 20.0,
                ["meanAnomalyAtEpoch"] = 1.2,
                ["epoch"] = 90.0,
                ["mu"] = 3.5316e12,
                ["referenceBody"] = "Kerbin",
                ["timeToAp"] = timeToAp,
                ["timeToPe"] = timeToPe,
            };

        private static VesselOrbit OrbitUnder(string physicsMode, Dictionary<string, object?> raw)
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: raw,
                physics: new Dictionary<string, object?> { ["mode"] = physicsMode },
                bodies: KerbinAndMun());
            return VesselViewProvider.BuildOrbit(snapshot)!;
        }

        [Theory]
        [InlineData("Unpacked")]
        [InlineData("OnRails")]
        public void TheCraftsOwnReadingOfItsOrbitCarriesItsApsidesAsHeightsAndInstants(string physicsMode)
        {
            var raw = RawOrbit(0.01, 1234.5, 2345.6);
            raw["apoapsisAlt"] = 90_000.0;
            raw["periapsisAlt"] = 75_000.0;
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: raw,
                physics: new Dictionary<string, object?> { ["mode"] = physicsMode },
                bodies: KerbinAndMun());
            snapshot.Ut = 10_000;

            var reading = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitReadingWire(snapshot));
            Assert.Equal(90_000.0, reading["apoapsis"]);
            Assert.Equal(75_000.0, reading["periapsis"]);
            Assert.Equal(11_234.5, reading["apoapsisUt"]);
            Assert.Equal(12_345.6, reading["periapsisUt"]);

            var published = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitWire(snapshot));
            Assert.False(published.ContainsKey("apoapsisUt"));
            Assert.False(published.ContainsKey("periapsis"));
        }

        [Fact]
        public void TheLightAThresholdReadsIsStampedWithItsCraftAndIsAThresholdSource()
        {
            Assert.True(ScetThresholdSources.CoreOnly.Knows(VesselViewProvider.LightTopic));
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });
            Assert.Null(VesselViewProvider.BuildLightReadingWire(snapshot));
        }

        [Fact]
        public void AHyperbolicOrbitHasNoApoapsisAndAnUnreportedApsisIsNotKnown()
        {
            var raw = RawOrbit(1.5, double.PositiveInfinity, -50.0);
            raw["apoapsisAlt"] = -1.0;
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: raw,
                physics: new Dictionary<string, object?> { ["mode"] = "Unpacked" },
                bodies: KerbinAndMun());

            var reading = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitReadingWire(snapshot));
            Assert.Null(reading["apoapsis"]);
            Assert.Null(reading["periapsis"]);
            Assert.Null(reading["apoapsisUt"]);
            Assert.Null(reading["periapsisUt"]);
        }

        /// <summary>
        /// Under physics the orbit carries KSP's own apsis countdowns, exactly as KSP
        /// computed them, and the wire carries them too.
        /// </summary>
        [Fact]
        public void UnderPhysicsTheOrbitCarriesKspsOwnApsisCountdowns()
        {
            var orbit = OrbitUnder("Unpacked", RawOrbit(0.01, 1234.5, 2345.6));

            Assert.Equal(Quality.Loaded, orbit.Meta.Quality);
            Assert.Equal(1234.5, orbit.TimeToAp);
            Assert.Equal(2345.6, orbit.TimeToPe);

            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: RawOrbit(0.01, 1234.5, 2345.6),
                physics: new Dictionary<string, object?> { ["mode"] = "Unpacked" },
                bodies: KerbinAndMun());
            var wire = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitWire(snapshot));
            Assert.Equal(1234.5, wire["timeToAp"]);
            Assert.Equal(2345.6, wire["timeToPe"]);
        }

        /// <summary>
        /// On rails the conic answers the same figures exactly, and a countdown would
        /// change every tick and defeat the channel's change gate, so neither is sent.
        /// </summary>
        [Theory]
        [InlineData("Packed")]
        [InlineData("OnRails")]
        public void OnRailsTheOrbitCarriesNoApsisCountdowns(string physicsMode)
        {
            var orbit = OrbitUnder(physicsMode, RawOrbit(0.01, 1234.5, 2345.6));

            Assert.Null(orbit.TimeToAp);
            Assert.Null(orbit.TimeToPe);
        }

        /// <summary>
        /// A threshold alarm on an apsis countdown has to be able to fire during a
        /// rails warp, where the published wire carries none: the simulation reads
        /// KSP's live figure for its own comparison.
        /// </summary>
        [Fact]
        public void ThePublishedWireHasNoCountdownOnRailsButTheSimulationsReadingDoes()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: RawOrbit(0.01, 1234.5, 2345.6),
                physics: new Dictionary<string, object?> { ["mode"] = "OnRails" },
                bodies: KerbinAndMun());

            var published = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitWire(snapshot));
            Assert.Null(published["timeToAp"]);

            var read = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitReadingWire(snapshot));
            Assert.Equal(1234.5, read["timeToAp"]);
            Assert.Equal(2345.6, read["timeToPe"]);

            var reader = new Sitrep.Host.Alarms.SnapshotScetStateReader(snapshot, Sitrep.Host.Alarms.ScetThresholdSources.CoreOnly);
            var reading = reader.Read("vessel:" + VesselGuid, "vessel.orbit", "timeToAp");
            Assert.Equal(Sitrep.Host.Alarms.ScetReadingStatus.Observed, reading.Status);
            Assert.Equal(1234.5, reading.Value);
        }

        /// <summary>
        /// Where KSP has no next apsis the countdown is null, never 0: a hyperbolic
        /// orbit has no apoapsis (KSP says +Infinity) and, once its periapsis has
        /// passed, no periapsis either (KSP says a negative number).
        /// </summary>
        [Fact]
        public void AnApsisKspCannotCountToIsNullNotZero()
        {
            var approaching = OrbitUnder("Unpacked", RawOrbit(1.4, double.PositiveInfinity, 300.0));
            Assert.Null(approaching.TimeToAp);
            Assert.Equal(300.0, approaching.TimeToPe);

            var departing = OrbitUnder("Unpacked", RawOrbit(1.4, double.PositiveInfinity, -300.0));
            Assert.Null(departing.TimeToAp);
            Assert.Null(departing.TimeToPe);

            var unreported = OrbitUnder("Unpacked", RawOrbit(0.01, null, double.NaN));
            Assert.Null(unreported.TimeToAp);
            Assert.Null(unreported.TimeToPe);
        }

        /// <summary>At the apsis itself KSP says 0, and 0 is carried as the real figure it is.</summary>
        [Fact]
        public void ACraftAtAnApsisCountsZeroToIt()
        {
            var orbit = OrbitUnder("Unpacked", RawOrbit(0.01, 900.0, 0.0));

            Assert.Equal(0.0, orbit.TimeToPe);
            Assert.Equal(900.0, orbit.TimeToAp);
        }

        [Fact]
        public void BuildOrbitMapsRawElementsWithNoEccentricAnomalyFieldAndNullEncounterByDefault()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 5.0,
                    ["lan"] = 10.0,
                    ["argPe"] = 20.0,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["encounter"] = null,
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit);
            Assert.Equal(1, orbit!.ReferenceBodyIndex);
            Assert.Equal(700_000.0, orbit.Sma);
            Assert.Equal(0.01, orbit.Ecc);
            Assert.Equal(5.0, orbit.Inc);
            Assert.Equal(10.0, orbit.Lan);
            Assert.Equal(20.0, orbit.ArgPe);
            Assert.Equal(1.2, orbit.MeanAnomalyAtEpoch);
            Assert.Equal(90.0, orbit.Epoch);
            Assert.Equal(3.5316e12, orbit.Mu);
            Assert.Null(orbit.Encounter);
            Assert.Equal("vessel:" + VesselGuid, orbit.Meta.Source);

            // O-1: structurally impossible for VesselOrbit to carry an
            // eccentricAnomaly field -- prove it doesn't leak through the
            // REAL wire-serialization path either.
            var wire = VesselViewProvider.BuildOrbitWire(snapshot);
            var streamData = new Sitrep.Contract.StreamData<object?>
            {
                Topic = VesselViewProvider.OrbitTopic,
                Payload = wire,
                Meta = new Meta { Source = "vessel", ValidAt = 0, Vantage = "host", Quality = Quality.OnRails, Active = true, Staleness = Staleness.Fresh },
            };
            var json = EnvelopeCodec.WriteStreamData(streamData);
            Assert.DoesNotContain("eccentricAnomaly", json);
            Assert.Contains("\"sma\":700000", json);
        }

        /// <summary>
        /// The seed for a path from the last known state comes off the archive, which
        /// holds exactly what this channel's source produced. Handing the reader a
        /// contract type instead passed while every ask in the real game was refused.
        /// </summary>
        [Fact]
        public void WhatTheOrbitChannelRecordsSeedsAPropagationAtTheStateTheElementsDescribe()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 5.0,
                    ["lan"] = 10.0,
                    ["argPe"] = 20.0,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["encounter"] = null,
                },
                bodies: KerbinAndMun());
            var archive = new Sitrep.Core.Archive();
            archive.Record(VesselViewProvider.OrbitTopic, VesselViewProvider.BuildOrbitWire(snapshot), 100);

            OrbitElements? heard = null;
            var body = -1;
            var observed = Sitrep.Core.DelayedStateReader.Read(
                archive,
                VesselViewProvider.OrbitTopic,
                "ksc",
                60,
                1000,
                payload => ChannelEngine.OrbitPayloadToState(payload, out heard, out body));

            Assert.True(observed.Established, observed.Reason);
            Assert.Equal(100, observed.ObservedAtUt);
            Assert.Equal(1, body);

            // Angles on the wire are degrees and elements are radians, so a seed read
            // without converting them is a craft in the wrong plane.
            var expected = OrbitElements.FromKspDegrees(700_000.0, 0.01, 5.0, 10.0, 20.0, 1.2, 90.0, 3.5316e12);
            Assert.Equal(expected.Inc, heard!.Value.Inc, 12);
            var state = Sitrep.Propagation.KeplerProvider.StateFrom(heard.Value, 90.0);
            var want = Sitrep.Propagation.KeplerProvider.StateFrom(expected, 90.0);
            Assert.Equal(want.Position.X, state.Position.X, 3);
            Assert.Equal(want.Position.Z, state.Position.Z, 3);
            Assert.True(System.Math.Abs(state.Position.Z) > 1.0, "an inclined orbit should leave the plane here");
        }

        [Fact]
        public void APathsFirstPointIsWhereAKnownOrbitInDegreesPutsTheCraft()
        {
            // Inclination 90 and argument of periapsis 90 put periapsis over the pole, so
            // a circular craft at mean anomaly zero is exactly at (0, 0, r). Read as
            // radians those same numbers place it about a thousand kilometres away.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.0,
                    ["inc"] = 90.0,
                    ["lan"] = 0.0,
                    ["argPe"] = 90.0,
                    ["meanAnomalyAtEpoch"] = 0.0,
                    ["epoch"] = 100.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["encounter"] = null,
                },
                bodies: KerbinAndMun());

            var state = ChannelEngine.OrbitPayloadToState(
                VesselViewProvider.BuildOrbitWire(snapshot), out var heard, out var body);
            Assert.NotNull(state);

            var seed = new PropagationSeed(state!.Value.State, body, 100.0, heard!.Value.Mu);
            IPropagationFromState provider = new Sitrep.Propagation.KeplerProvider();
            var first = provider.PropagateFromState(seed, 1000.0, 4, PropagationCertification.CertifiedOnly).States[0];

            Assert.Equal(0.0, first.X, 3);
            Assert.Equal(0.0, first.Y, 3);
            Assert.Equal(700_000.0, first.Z, 3);
        }

        [Fact]
        public void HalfAPhysicsStepOfGravityBringsTheVelocityToThePositionsInstant()
        {
            // Measured on a live game: 0.072 m/s at 100 km, which is 7.2 m/s2 times 0.01 s.
            var read = new StateVector(new Vector3d(700_000.0, 0.0, 0.0), new Vector3d(0.0, 2246.0, 0.0));

            var underPhysics = ChannelEngine.AtTheSameInstant(read, 3.5316e12, 0.02);

            Assert.Equal(0.07207, underPhysics.Velocity.X, 4);
            Assert.Equal(2246.0, underPhysics.Velocity.Y, 9);
            Assert.Equal(700_000.0, underPhysics.Position.X, 9);
        }

        [Fact]
        public void OnlyASampleReadUnderPhysicsNeedsTheCorrection()
        {
            Dictionary<string, object?> Sample(Quality quality) => new Dictionary<string, object?>
            {
                ["meta"] = new Dictionary<string, object?> { ["quality"] = (int)quality },
            };

            Assert.Equal(0.02, ChannelEngine.PhysicsStepOf(Sample(Quality.Loaded)));
            Assert.Null(ChannelEngine.PhysicsStepOf(Sample(Quality.OnRails)));
            Assert.Null(ChannelEngine.PhysicsStepOf(null));
        }

        [Fact]
        public void ACraftOnRailsKeepsTheVelocityItWasReadWith()
        {
            var read = new StateVector(new Vector3d(700_000.0, 0.0, 0.0), new Vector3d(0.0, 2246.0, 0.0));

            Assert.Equal(0.0, ChannelEngine.AtTheSameInstant(read, 3.5316e12, null).Velocity.X);
        }

        [Fact]
        public void AnOrbitSampleWithNoConicInItSeedsNothing()
        {
            Assert.Null(ChannelEngine.OrbitPayloadToState(null, out _, out _));
            Assert.Null(ChannelEngine.OrbitPayloadToState(
                new Dictionary<string, object?> { ["sma"] = 0.0, ["ecc"] = 1.0 }, out _, out _));
        }

        /// <summary>
        /// The horizon reaches a client through a hand-written dictionary, so a field
        /// added to the contract class and not to that dictionary is dropped without
        /// a sound and the client sees null for ever.
        /// </summary>
        [Fact]
        public void TheOrbitWireCarriesTheHorizonsDepartureKnots()
        {
            VesselViewProvider.SetHorizonSource((_, _) => new PropagationHorizon
            {
                Kind = PropagationHorizonKind.Until,
                TrajectoryKind = TrajectoryKind.Integrated,
                UntilUt = 500.0,
                Departure = new List<PropagationDepartureKnot>
                {
                    new PropagationDepartureKnot { UntilUt = 300.0, Metres = 12.5, MetresPerSecond = 0.25 },
                    new PropagationDepartureKnot { UntilUt = 500.0, Metres = 40.0, MetresPerSecond = 0.5 },
                },
            });
            try
            {
                var snapshot = SnapshotWith(
                    identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                    orbit: RawOrbit(0.01, null, null),
                    physics: new Dictionary<string, object?> { ["mode"] = "OnRails" },
                    bodies: KerbinAndMun());

                var wire = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitWire(snapshot));
                var horizon = Assert.IsType<Dictionary<string, object?>>(wire["horizon"]);
                var knots = Assert.IsType<List<Dictionary<string, object?>>>(horizon["departure"]);

                Assert.Equal(2, knots.Count);
                Assert.Equal(300.0, knots[0]["untilUt"]);
                Assert.Equal(12.5, knots[0]["metres"]);
                Assert.Equal(0.5, knots[1]["metresPerSecond"]);
            }
            finally
            {
                VesselViewProvider.SetHorizonSource(null);
            }
        }

        [Fact]
        public void TheOrbitWireWritesNullDepartureWhenNoneIsStated()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: RawOrbit(0.01, null, null),
                physics: new Dictionary<string, object?> { ["mode"] = "OnRails" },
                bodies: KerbinAndMun());

            var wire = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitWire(snapshot));
            var horizon = Assert.IsType<Dictionary<string, object?>>(wire["horizon"]);

            Assert.True(horizon.ContainsKey("departure"));
            Assert.Null(horizon["departure"]);
        }

        [Fact]
        public void BuildOrbitMapsThePatchChainWithBodyNameStringsAndTranslatesImpactToCollision()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 5.0,
                    ["lan"] = 10.0,
                    ["argPe"] = 20.0,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["encounter"] = null,
                    ["patches"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["sma"] = 700_000.0,
                            ["ecc"] = 0.01,
                            ["inc"] = 5.0,
                            ["lan"] = 10.0,
                            ["argPe"] = 20.0,
                            ["meanAnomalyAtEpoch"] = 1.2,
                            ["epoch"] = 90.0,
                            ["period"] = 2500.0,
                            ["startUt"] = 0.0,
                            ["endUt"] = 2500.0,
                            ["patchStartTransition"] = "INITIAL",
                            // KspHost.BuildOrbitPatchEntry translates KSP's own
                            // "IMPACT" enum spelling to "COLLISION" -- assert
                            // the RAW dict already carries the translated
                            // string (this test exercises the Host-side
                            // mapper, not KspHost itself, but pins the
                            // contract between them).
                            ["patchEndTransition"] = "COLLISION",
                            ["peA"] = 90_000.0,
                            ["apA"] = 240_000.0,
                            ["semiLatusRectum"] = 690_000.0,
                            ["semiMinorAxis"] = 695_000.0,
                            ["referenceBody"] = "Kerbin",
                            ["closestEncounterBody"] = null,
                        },
                    },
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit);
            var patch = Assert.Single(orbit!.Patches);
            Assert.Equal(700_000.0, patch.Sma);
            Assert.Equal(0.01, patch.Ecc);
            Assert.Equal(2500.0, patch.Period);
            Assert.Equal(0.0, patch.StartUt);
            Assert.Equal(2500.0, patch.EndUt);
            Assert.Equal(TransitionType.Initial, patch.PatchStartTransition);
            Assert.Equal(TransitionType.Collision, patch.PatchEndTransition);
            Assert.Equal(90_000.0, patch.PeA);
            Assert.Equal(240_000.0, patch.ApA);
            Assert.Equal(690_000.0, patch.SemiLatusRectum);
            Assert.Equal(695_000.0, patch.SemiMinorAxis);
            Assert.Equal("Kerbin", patch.ReferenceBody);
            Assert.Null(patch.ClosestEncounterBody);
        }

        private static Dictionary<string, object?> RawPatch(double sma, double ecc, double? period, double? apA) =>
            new Dictionary<string, object?>
            {
                ["sma"] = sma,
                ["ecc"] = ecc,
                ["inc"] = 5.0,
                ["lan"] = 10.0,
                ["argPe"] = 20.0,
                ["meanAnomalyAtEpoch"] = -1.2,
                ["epoch"] = 90.0,
                ["period"] = period,
                ["startUt"] = 90.0,
                ["endUt"] = 2500.0,
                ["patchStartTransition"] = "ENCOUNTER",
                ["patchEndTransition"] = "ESCAPE",
                ["peA"] = 41_000.0,
                ["apA"] = apA,
                ["semiLatusRectum"] = 550_000.0,
                ["semiMinorAxis"] = -660_000.0,
                ["referenceBody"] = "Mun",
                ["closestEncounterBody"] = null,
                ["mu"] = 6.5138398e10,
            };

        private static VesselOrbit OrbitWithPatches(params Dictionary<string, object?>[] patches)
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 5.0,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["patches"] = new List<object?>(patches),
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);
            Assert.NotNull(orbit);
            return orbit!;
        }

        // KSP reports an infinite period and a negative apoapsis altitude for a
        // hyperbolic patch. Neither exists on an open orbit, so both are absent
        // and the patch itself is carried.
        [Theory]
        [InlineData(double.PositiveInfinity, -2_800_000.0)]
        [InlineData(double.NaN, double.NaN)]
        public void BuildOrbitCarriesAnOpenPatchWithNoPeriodAndNoApoapsis(double rawPeriod, double rawApA)
        {
            var orbit = OrbitWithPatches(RawPatch(-786_168.0, 1.307, rawPeriod, rawApA));

            var patch = Assert.Single(orbit.Patches);
            Assert.Equal(-786_168.0, patch.Sma);
            Assert.Equal(1.307, patch.Ecc);
            Assert.Null(patch.Period);
            Assert.Null(patch.ApA);
            Assert.Equal(41_000.0, patch.PeA);
            Assert.Equal(6.5138398e10, patch.Mu);
            Assert.Equal(TransitionType.Encounter, patch.PatchStartTransition);
            Assert.Equal(TransitionType.Escape, patch.PatchEndTransition);
        }

        [Fact]
        public void BuildOrbitCarriesAnOpenPatchWhoseRawPeriodAndApoapsisAreMissing()
        {
            var orbit = OrbitWithPatches(RawPatch(-786_168.0, 1.307, period: null, apA: null));

            var patch = Assert.Single(orbit.Patches);
            Assert.Null(patch.Period);
            Assert.Null(patch.ApA);
        }

        [Fact]
        public void BuildOrbitWritesAnOpenPatchPeriodAndApoapsisAsExplicitNulls()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 5.0,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["patches"] = new List<object?>
                    {
                        RawPatch(-786_168.0, 1.307, double.PositiveInfinity, -2_800_000.0),
                    },
                },
                bodies: KerbinAndMun());

            var wire = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildOrbitWire(snapshot));
            var patches = Assert.IsAssignableFrom<System.Collections.IEnumerable>(wire["patches"]);
            var patch = Assert.IsType<Dictionary<string, object?>>(Assert.Single(patches.Cast<object?>()));
            Assert.True(patch.ContainsKey("period"));
            Assert.Null(patch["period"]);
            Assert.True(patch.ContainsKey("apA"));
            Assert.Null(patch["apA"]);
        }

        // A closed patch always has both, so one without either is a broken
        // read and is left out as before.
        [Theory]
        [InlineData(null, 240_000.0)]
        [InlineData(2500.0, null)]
        public void BuildOrbitLeavesOutAClosedPatchMissingItsPeriodOrApoapsis(double? period, double? apA)
        {
            var orbit = OrbitWithPatches(RawPatch(700_000.0, 0.01, period, apA));

            Assert.Empty(orbit.Patches);
        }

        [Fact]
        public void BuildOrbitDefaultsPatchesToAnEmptyListNeverNull()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 5.0,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit);
            Assert.Empty(orbit!.Patches);
        }

        [Fact]
        public void BuildOrbitMapsAPresentEncounterToATypedRecord()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 0.0,
                    ["lan"] = 0.0,
                    ["argPe"] = 0.0,
                    ["meanAnomalyAtEpoch"] = 0.0,
                    ["epoch"] = 0.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["encounter"] = new Dictionary<string, object?>
                    {
                        ["transitionType"] = "ENCOUNTER",
                        ["transitionUt"] = 12345.0,
                        ["body"] = "Mun",
                    },
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit!.Encounter);
            Assert.Equal(TransitionType.Encounter, orbit.Encounter!.TransitionType);
            Assert.Equal(12345.0, orbit.Encounter.TransitionUt);
            Assert.Equal(2, orbit.Encounter.BodyIndex); // Mun resolved
        }

        [Fact]
        public void BuildOrbitMapsAPresentEscapeEncounterToATypedRecordToo()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 0.0,
                    ["lan"] = 0.0,
                    ["argPe"] = 0.0,
                    ["meanAnomalyAtEpoch"] = 0.0,
                    ["epoch"] = 0.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    ["encounter"] = new Dictionary<string, object?>
                    {
                        ["transitionType"] = "ESCAPE",
                        ["transitionUt"] = 54321.0,
                        ["body"] = "Kerbin",
                    },
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit!.Encounter);
            Assert.Equal(TransitionType.Escape, orbit.Encounter!.TransitionType);
        }

        // ---- Fix A (O-9 reproduced): KSP's own nextPatch is routinely
        // non-null but INACTIVE, or ends the current patch in a FINAL/
        // INITIAL transition rather than a genuine SOI change -- neither is
        // a real upcoming encounter/escape. Gonogo.KSP.KspHost gates the raw
        // capture on nextPatch.activePatch + transitionType in
        // {ENCOUNTER,ESCAPE} (layer 1); this defensive backstop (layer 2)
        // means even an ALREADY-RECORDED phantom payload (captured before
        // that fix existed -- exactly what the real reference recording
        // contains, 809/816 orbit samples) maps to encounter:null on
        // replay too, never a fabricated transition. ----

        [Theory]
        [InlineData("FINAL")]
        [InlineData("INITIAL")]
        public void BuildOrbitRejectsAPhantomEncounterFromAnInactiveOrNonTransitionPatch(string transitionType)
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.01,
                    ["inc"] = 0.0,
                    ["lan"] = 0.0,
                    ["argPe"] = 0.0,
                    ["meanAnomalyAtEpoch"] = 0.0,
                    ["epoch"] = 0.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                    // Exactly the raw shape KspHost captured for the 809/816
                    // phantom orbit samples in the real reference recording --
                    // a finite transitionUt and a real-looking body, but a
                    // FINAL/INITIAL transitionType (never a genuine encounter).
                    ["encounter"] = new Dictionary<string, object?>
                    {
                        ["transitionType"] = transitionType,
                        ["transitionUt"] = 99999.0,
                        ["body"] = (string?)null,
                    },
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit);
            Assert.Null(orbit!.Encounter);

            // Prove it on the real wire path too, not just the typed record.
            var wire = VesselViewProvider.BuildOrbitWire(snapshot);
            Assert.IsType<Dictionary<string, object?>>(wire);
            Assert.Null(((Dictionary<string, object?>)wire!)["encounter"]);
        }

        [Fact]
        public void BuildOrbitReturnsNullWhenOrbitGroupIsExplicitlyNullNoOrbitDriver()
        {
            // Mirrors KspHost.TryBuildGroup's real shape for "no orbit
            // driver" (e.g. a just-spawned EVA): the "orbit" KEY is present
            // on the vessel dict, but its VALUE is null -- distinct from the
            // key being absent entirely, though BuildOrbit treats both the
            // same way (R1: absence is absence, however it's spelled).
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?>
                    {
                        ["identity"] = new Dictionary<string, object?> { ["id"] = VesselGuid },
                        ["orbit"] = null,
                    },
                    ["bodies"] = KerbinAndMun(),
                },
            };

            Assert.Null(VesselViewProvider.BuildOrbit(snapshot));
        }

        [Fact]
        public void BuildOrbitTreatsNonFiniteLanAndArgPeAsAbsentNotAsNaNOnTheWire()
        {
            // A non-finite value is never a wire value: it surfaces as an absent (null) field and does not gate the whole vessel.orbit record to null.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.0,
                    ["inc"] = 0.0,
                    ["lan"] = double.NaN,
                    ["argPe"] = double.NaN,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit); // NOT gated to null just because lan/argPe are undefined
            Assert.Null(orbit!.Lan); // non-finite -> null, never NaN or 0
            Assert.Null(orbit.ArgPe); // non-finite -> null, never NaN or 0
            Assert.Equal(700_000.0, orbit.Sma); // the rest of the record is unaffected

            // Prove it holds through the REAL wire-serialization path too --
            // a bare NaN token isn't valid JSON, and a stringified "NaN"
            // would poison a numeric field.
            var wire = VesselViewProvider.BuildOrbitWire(snapshot);
            var streamData = new Sitrep.Contract.StreamData<object?>
            {
                Topic = VesselViewProvider.OrbitTopic,
                Payload = wire,
                Meta = new Meta { Source = "vessel", ValidAt = 0, Vantage = "host", Quality = Quality.OnRails, Active = true, Staleness = Staleness.Fresh },
            };
            var json = EnvelopeCodec.WriteStreamData(streamData);
            Assert.DoesNotContain("NaN", json);
            Assert.DoesNotContain("Infinity", json);
            Assert.Contains("\"lan\":null", json);
            Assert.Contains("\"argPe\":null", json);
        }

        [Fact]
        public void BuildOrbitTreatsInfiniteScalarsAsAbsentToo()
        {
            // Same rule (R1/F-1) applied to +/-Infinity, not just NaN --
            // GetDouble's non-finite check must cover both.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 700_000.0,
                    ["ecc"] = 0.0,
                    ["inc"] = 0.0,
                    ["lan"] = double.PositiveInfinity,
                    ["argPe"] = double.NegativeInfinity,
                    ["meanAnomalyAtEpoch"] = 1.2,
                    ["epoch"] = 90.0,
                    ["mu"] = 3.5316e12,
                    ["referenceBody"] = "Kerbin",
                },
                bodies: KerbinAndMun());

            var orbit = VesselViewProvider.BuildOrbit(snapshot);

            Assert.NotNull(orbit);
            Assert.Null(orbit!.Lan);
            Assert.Null(orbit.ArgPe);
        }

        [Fact]
        public void BuildOrbitReturnsNullWhenReferenceBodyCannotBeResolved()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["sma"] = 1.0,
                    ["ecc"] = 0.0,
                    ["inc"] = 0.0,
                    ["lan"] = 0.0,
                    ["argPe"] = 0.0,
                    ["meanAnomalyAtEpoch"] = 0.0,
                    ["epoch"] = 0.0,
                    ["mu"] = 1.0,
                    ["referenceBody"] = "NotInBodiesList",
                },
                bodies: KerbinAndMun());

            Assert.Null(VesselViewProvider.BuildOrbit(snapshot));
        }


        [Fact]
        public void BuildOrbitTruthMapsTruthVectorsAndFrameFlag()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>
                {
                    ["truthPosition"] = new[] { 1.0, 2.0, 3.0 },
                    ["truthVelocity"] = new[] { 4.0, 5.0, 6.0 },
                    ["truthFrameRotating"] = true,
                },
                bodies: null);

            var truth = VesselViewProvider.BuildOrbitTruth(snapshot);

            Assert.NotNull(truth);
            Assert.Equal(1.0, truth!.Position.X);
            Assert.Equal(2.0, truth.Position.Y);
            Assert.Equal(3.0, truth.Position.Z);
            Assert.Equal(4.0, truth.Velocity.X);
            Assert.True(truth.FrameRotating);
            Assert.Equal("vessel:" + VesselGuid, truth.Meta.Source);
        }

        [Fact]
        public void BuildOrbitTruthReturnsNullWhenVectorsAreMissing()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                orbit: new Dictionary<string, object?>(),
                bodies: null);

            Assert.Null(VesselViewProvider.BuildOrbitTruth(snapshot));
        }


        [Fact]
        public void BuildFlightMapsAllMeasurementsAndRenamesDynamicPressureToKPaSuffixed()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                flight: new Dictionary<string, object?>
                {
                    ["latitude"] = -0.05,
                    ["longitude"] = 179.9,
                    ["altitudeAsl"] = 71000.0,
                    ["altitudeAslCentreOfMass"] = 70998.9,
                    ["altitudeTerrain"] = 70500.0,
                    ["verticalSpeed"] = 12.5,
                    ["surfaceSpeed"] = 2200.0,
                    ["orbitalSpeed"] = 2300.0,
                    ["gForce"] = 1.1,
                    ["dynamicPressure"] = 3.4,
                    ["mach"] = 6.2,
                    ["atmDensity"] = 0.02,
                    ["externalTemperature"] = 289.4,
                    ["atmosphericTemperature"] = 250.1,
                    ["missionTime"] = 400.0,
                });

            var flight = VesselViewProvider.BuildFlight(snapshot);

            Assert.NotNull(flight);
            Assert.Equal(-0.05, flight!.Latitude);
            Assert.Equal(179.9, flight.Longitude);
            Assert.Equal(71000.0, flight.AltitudeAsl);
            Assert.Equal(70998.9, flight.AltitudeAslCentreOfMass);
            Assert.Equal(3.4, flight.DynamicPressureKPa);
            Assert.Equal(289.4, flight.ExternalTemperature);
            Assert.Equal(250.1, flight.AtmosphericTemperature);
            Assert.Equal("vessel:" + VesselGuid, flight.Meta.Source);
        }

        /// <summary>
        /// A craft whose centre of mass the game does not give still has its
        /// flight readings, with that one altitude null and never the root
        /// part's altitude or zero in its place.
        /// </summary>
        [Theory]
        [InlineData(false)]
        [InlineData(true)]
        public void BuildFlightLeavesTheCentreOfMassAltitudeNullWhenItIsNotRead(bool statedAsNull)
        {
            var raw = new Dictionary<string, object?>
            {
                ["latitude"] = -0.05,
                ["longitude"] = 179.9,
                ["altitudeAsl"] = 71000.0,
                ["altitudeTerrain"] = 70500.0,
                ["verticalSpeed"] = 12.5,
                ["surfaceSpeed"] = 2200.0,
                ["orbitalSpeed"] = 2300.0,
                ["gForce"] = 1.1,
                ["dynamicPressure"] = 3.4,
                ["mach"] = 6.2,
                ["atmDensity"] = 0.02,
                ["externalTemperature"] = 289.4,
                ["atmosphericTemperature"] = 250.1,
            };
            if (statedAsNull)
            {
                raw["altitudeAslCentreOfMass"] = null;
            }
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                flight: raw);

            var flight = VesselViewProvider.BuildFlight(snapshot);

            Assert.NotNull(flight);
            Assert.Equal(71000.0, flight!.AltitudeAsl);
            Assert.Null(flight.AltitudeAslCentreOfMass);
        }

        [Fact]
        public void BuildFlightReturnsNullWhenAtmosphericTemperaturesAreMissing()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                flight: new Dictionary<string, object?>
                {
                    ["latitude"] = -0.05,
                    ["longitude"] = 179.9,
                    ["altitudeAsl"] = 71000.0,
                    ["altitudeTerrain"] = 70500.0,
                    ["verticalSpeed"] = 12.5,
                    ["surfaceSpeed"] = 2200.0,
                    ["orbitalSpeed"] = 2300.0,
                    ["gForce"] = 1.1,
                    ["dynamicPressure"] = 3.4,
                    ["mach"] = 6.2,
                    ["atmDensity"] = 0.02,
                    // externalTemperature / atmosphericTemperature deliberately missing
                });

            Assert.Null(VesselViewProvider.BuildFlight(snapshot));
        }

        [Fact]
        public void BuildFlightReturnsNullWhenFlightGroupIsMissing()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildFlight(snapshot));
        }

        [Fact]
        public void BuildFlightReturnsNullOnAnyMissingRequiredMeasurementRatherThanAPartialRecord()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                flight: new Dictionary<string, object?>
                {
                    ["latitude"] = 0.0,
                    // longitude deliberately missing
                    ["altitudeAsl"] = 1.0,
                    ["altitudeTerrain"] = 1.0,
                    ["verticalSpeed"] = 1.0,
                    ["surfaceSpeed"] = 1.0,
                    ["orbitalSpeed"] = 1.0,
                    ["gForce"] = 1.0,
                    ["dynamicPressure"] = 1.0,
                    ["mach"] = 1.0,
                    ["atmDensity"] = 1.0,
                });

            Assert.Null(VesselViewProvider.BuildFlight(snapshot));
        }

        // M1 Task 2 -- remaining vessel read channels + time.warp


        [Fact]
        public void BuildAttitudeMapsBothNamedFrames()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                attitude: new Dictionary<string, object?>
                {
                    ["pitch"] = 12.5,
                    ["heading"] = 270.0,
                    ["roll"] = -3.0,
                    ["pitchRootFrame"] = 11.0,
                    ["headingRootFrame"] = 268.5,
                    ["rollRootFrame"] = -2.5,
                });

            var attitude = VesselViewProvider.BuildAttitude(snapshot);

            Assert.NotNull(attitude);
            Assert.Equal(12.5, attitude!.Pitch);
            Assert.Equal(270.0, attitude.Heading);
            Assert.Equal(-3.0, attitude.Roll);
            Assert.Equal(11.0, attitude.PitchRootFrame);
            Assert.Equal(268.5, attitude.HeadingRootFrame);
            Assert.Equal(-2.5, attitude.RollRootFrame);
            Assert.Equal("vessel:" + VesselGuid, attitude.Meta.Source);
        }

        [Fact]
        public void BuildAttitudeCarriesTheAngleOfAttackWhenGivenAndLeavesItAbsentOtherwise()
        {
            var fields = new Dictionary<string, object?>
            {
                ["pitch"] = 12.5,
                ["heading"] = 270.0,
                ["roll"] = -3.0,
                ["pitchRootFrame"] = 11.0,
                ["headingRootFrame"] = 268.5,
                ["rollRootFrame"] = -2.5,
            };
            var without = VesselViewProvider.BuildAttitude(SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, attitude: fields));
            Assert.Null(without!.AngleOfAttack);

            fields["angleOfAttack"] = 4.25;
            var with = VesselViewProvider.BuildAttitude(SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, attitude: fields));
            Assert.Equal(4.25, with!.AngleOfAttack);
        }

        [Fact]
        public void BuildAttitudeCarriesHowTheVesselTurnsWhenGivenAndLeavesItAbsentOtherwise()
        {
            var fields = new Dictionary<string, object?>
            {
                ["pitch"] = 12.5,
                ["heading"] = 270.0,
                ["roll"] = -3.0,
                ["pitchRootFrame"] = 11.0,
                ["headingRootFrame"] = 268.5,
                ["rollRootFrame"] = -2.5,
            };
            KspSnapshot Snapshot() => SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, attitude: fields);
            Assert.Null(VesselViewProvider.BuildAttitude(Snapshot())!.PitchRate);

            fields["pitchRate"] = 0.01;
            fields["yawRate"] = -0.02;
            fields["rollRate"] = 0.0;
            fields["sceneTurnsBelow"] = 100000.0;
            var wire = Assert.IsType<Dictionary<string, object?>>(VesselViewProvider.BuildAttitudeWire(Snapshot()));
            Assert.Equal(0.01, wire["pitchRate"]);
            Assert.Equal(-0.02, wire["yawRate"]);
            Assert.Equal(0.0, wire["rollRate"]);
            Assert.Equal(100000.0, wire["sceneTurnsBelow"]);
        }

        [Fact]
        public void BuildAttitudeReturnsNullWhenRootFrameFieldsAreMissing()
        {
            // The primary (CoM) frame present but the root-frame trio absent,
            // "two named frames or nothing" (kills V-9), never a
            // partial/undefined-frame record.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                attitude: new Dictionary<string, object?> { ["pitch"] = 12.5, ["heading"] = 270.0, ["roll"] = -3.0 });

            Assert.Null(VesselViewProvider.BuildAttitude(snapshot));
        }

        [Fact]
        public void BuildAttitudeWireCarriesBothFrames()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                attitude: new Dictionary<string, object?>
                {
                    ["pitch"] = 12.5,
                    ["heading"] = 270.0,
                    ["roll"] = -3.0,
                    ["pitchRootFrame"] = 11.0,
                    ["headingRootFrame"] = 268.5,
                    ["rollRootFrame"] = -2.5,
                });

            var wire = VesselViewProvider.BuildAttitudeWire(snapshot);
            var wireDict = Assert.IsType<Dictionary<string, object?>>(wire);

            Assert.Equal(12.5, wireDict["pitch"]);
            Assert.Equal(270.0, wireDict["heading"]);
            Assert.Equal(-3.0, wireDict["roll"]);
            Assert.Equal(11.0, wireDict["pitchRootFrame"]);
            Assert.Equal(268.5, wireDict["headingRootFrame"]);
            Assert.Equal(-2.5, wireDict["rollRootFrame"]);
        }

        [Fact]
        public void BuildAttitudeReturnsNullWhenGroupIsMissingNoReferenceBodyOrTransform()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildAttitude(snapshot));
        }


        [Fact]
        public void BuildResourcesMapsThreeWayAbsenceNotCarriedVsEmptyVsWholeChannelAbsent()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                resources: new Dictionary<string, object?>
                {
                    // Carried but currently empty -- a real, meaningful {0, >0}, never the legacy -1 sentinel (R-1).
                    ["ElectricCharge"] = new Dictionary<string, object?> { ["current"] = 0.0, ["max"] = 150.0 },
                    ["LiquidFuel"] = new Dictionary<string, object?> { ["current"] = 40.0, ["max"] = 100.0 },
                    // "MonoPropellant" deliberately NOT included -- not-carried (structural, R-1/R-3/R-4).
                });

            var resources = VesselViewProvider.BuildResources(snapshot);

            Assert.NotNull(resources);
            Assert.Equal("vessel:" + VesselGuid, resources!.Meta.Source);
            Assert.True(resources.Resources.ContainsKey("ElectricCharge"));
            Assert.Equal(0.0, resources.Resources["ElectricCharge"].Current);
            Assert.Equal(150.0, resources.Resources["ElectricCharge"].Max);
            Assert.Equal(40.0, resources.Resources["LiquidFuel"].Current);
            Assert.False(resources.Resources.ContainsKey("MonoPropellant")); // not-carried -> key absent, never a sentinel
        }

        [Fact]
        public void BuildResourcesCarriesTheGamesOwnDisplayNameWhereItGivesOneAndNullWhereItDoesNot()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                resources: new Dictionary<string, object?>
                {
                    ["ElectricCharge"] = new Dictionary<string, object?> { ["current"] = 1.0, ["max"] = 5.0, ["displayName"] = "Electric Charge" },
                    ["LiquidFuel"] = new Dictionary<string, object?> { ["current"] = 40.0, ["max"] = 100.0 },
                });

            var resources = VesselViewProvider.BuildResources(snapshot);

            Assert.Equal("Electric Charge", resources!.Resources["ElectricCharge"].DisplayName);
            Assert.Null(resources.Resources["LiquidFuel"].DisplayName);
        }

        [Fact]
        public void BuildResourcesReturnsEmptyMapNotNullWhenVesselCarriesNoTrackedResourcesAtAll()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                resources: new Dictionary<string, object?>());

            var resources = VesselViewProvider.BuildResources(snapshot);

            Assert.NotNull(resources); // vessel present -> channel present, even though the map is empty
            Assert.Empty(resources!.Resources);
        }

        [Fact]
        public void BuildResourcesReturnsNullWhenNoVesselAtAll()
        {
            Assert.Null(VesselViewProvider.BuildResources(new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() }));
        }


        [Fact]
        public void BuildThermalMapsRatiosAndHottestPart()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                thermal: new Dictionary<string, object?>
                {
                    ["maxSkinTempRatio"] = 0.4,
                    ["maxInternalTempRatio"] = 0.6,
                    ["hottestPartInternalTemp"] = 500.0,
                    ["hottestPartMaxTemp"] = 1200.0,
                    ["hottestPartSkinTemp"] = 800.0,
                    ["hottestPartSkinMaxTemp"] = 2400.0,
                    ["hottestPartName"] = "Mk1 Command Pod",
                    ["hottestPartId"] = "4012345678",
                });

            var thermal = VesselViewProvider.BuildThermal(snapshot);

            Assert.NotNull(thermal);
            Assert.Equal(0.4, thermal!.MaxSkinTempRatio);
            Assert.Equal(0.6, thermal.MaxInternalTempRatio);
            Assert.NotNull(thermal.HottestPart);
            Assert.Equal(500.0, thermal.HottestPart!.InternalTemp);
            Assert.Equal(2400.0, thermal.HottestPart.SkinMaxTemp);
            Assert.Equal("Mk1 Command Pod", thermal.HottestPart.Name);
            Assert.Equal("4012345678", thermal.HottestPart.Id);
        }

        [Fact]
        public void BuildThermalLeavesTheHottestPartSkinMaxNullWhereKspReportsNoSkinModel()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                thermal: new Dictionary<string, object?>
                {
                    ["maxInternalTempRatio"] = 0.6,
                    ["hottestPartInternalTemp"] = 500.0,
                    ["hottestPartMaxTemp"] = 1200.0,
                    ["hottestPartSkinTemp"] = 800.0,
                    ["hottestPartSkinMaxTemp"] = -1.0,
                    ["hottestPartName"] = "Mk1 Command Pod",
                });

            var thermal = VesselViewProvider.BuildThermal(snapshot);

            Assert.NotNull(thermal!.HottestPart);
            Assert.Null(thermal.HottestPart!.SkinMaxTemp);
        }

        [Fact]
        public void BuildThermalLeavesTheHottestPartIdNullWhenThePartHasNoFlightId()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                thermal: new Dictionary<string, object?>
                {
                    ["maxInternalTempRatio"] = 0.6,
                    ["hottestPartInternalTemp"] = 500.0,
                    ["hottestPartMaxTemp"] = 1200.0,
                    ["hottestPartSkinTemp"] = 800.0,
                    ["hottestPartSkinMaxTemp"] = 2400.0,
                    ["hottestPartName"] = "Mk1 Command Pod",
                });

            var thermal = VesselViewProvider.BuildThermal(snapshot);

            Assert.NotNull(thermal!.HottestPart);
            Assert.Null(thermal.HottestPart!.Id);
        }

        [Fact]
        public void BuildThermalMapsHottestEngineAndOverheatFlag()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                thermal: new Dictionary<string, object?>
                {
                    ["maxInternalTempRatio"] = 0.95,
                    ["hottestEngineTemp"] = 1850.0,
                    ["hottestEngineMaxTemp"] = 2000.0,
                    ["hottestEngineTempRatio"] = 0.925,
                    ["anyEnginesOverheating"] = true,
                });

            var thermal = VesselViewProvider.BuildThermal(snapshot);

            Assert.NotNull(thermal);
            Assert.Equal(1850.0, thermal!.HottestEngineTemp);
            Assert.Equal(2000.0, thermal.HottestEngineMaxTemp);
            Assert.Equal(0.925, thermal.HottestEngineTempRatio);
            Assert.True(thermal.AnyEnginesOverheating);
        }

        [Fact]
        public void BuildThermalLeavesEngineFieldsNullWhenVesselHasNoEngineParts()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                thermal: new Dictionary<string, object?>
                {
                    ["maxInternalTempRatio"] = 0.2,
                });

            var thermal = VesselViewProvider.BuildThermal(snapshot);

            Assert.NotNull(thermal);
            Assert.Null(thermal!.HottestEngineTemp);
            Assert.Null(thermal.HottestEngineMaxTemp);
            Assert.Null(thermal.HottestEngineTempRatio);
            Assert.Null(thermal.AnyEnginesOverheating);
        }

        [Fact]
        public void BuildThermalLeavesRatiosNullWhenNoPartHasAValidMaxTempTypedNotZero()
        {
            // KspHost seeds these at -Infinity and maps that to an omitted/null
            // key when no part qualifies -- P-5's "no valid part" case must
            // surface as a typed null ratio, never an indistinguishable-from-
            // real-data 0.0.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                thermal: new Dictionary<string, object?>());

            var thermal = VesselViewProvider.BuildThermal(snapshot);

            Assert.NotNull(thermal); // vessel HAS parts (thermal group present) -- just none with a valid maxTemp
            Assert.Null(thermal!.MaxSkinTempRatio);
            Assert.Null(thermal.MaxInternalTempRatio);
            Assert.Null(thermal.HottestPart);
        }

        [Fact]
        public void BuildThermalReturnsNullWhenVesselHasNoPartsAtAll()
        {
            // Distinct, coarser absence: no "thermal" group at all (KspHost's
            // BuildThermal returns null outright when parts.Count == 0).
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildThermal(snapshot));
        }


        [Theory]
        [InlineData("Orbit", SpeedDisplayMode.Orbit)]
        [InlineData("Surface", SpeedDisplayMode.Surface)]
        [InlineData("Target", SpeedDisplayMode.Target)]
        public void BuildControlReadsTheNavballSpeedMode(string raw, SpeedDisplayMode expected)
        {
            var control = new Dictionary<string, object?> { ["speedMode"] = raw };
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, control: control);

            Assert.Equal(expected, VesselViewProvider.BuildControl(snapshot)!.SpeedMode);
        }

        [Theory]
        [InlineData(null)]
        [InlineData("SomethingTheGameAddedLater")]
        public void BuildControlLeavesTheSpeedModeAbsentWhenTheGameStatesNoneItKnows(string? raw)
        {
            var control = new Dictionary<string, object?> { ["speedMode"] = raw };
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, control: control);

            Assert.Null(VesselViewProvider.BuildControl(snapshot)!.SpeedMode);
        }

        [Fact]
        public void BuildControlMapsEveryFieldAndActionGroupArray()
        {
            var control = new Dictionary<string, object?>
            {
                ["sas"] = true,
                ["sasMode"] = "Prograde",
                ["speedMode"] = "Surface",
                ["rcs"] = false,
                ["gear"] = true,
                ["brakes"] = false,
                ["lights"] = true,
                ["abort"] = true,
                ["precisionControl"] = true,
                ["throttle"] = 2.0, // V-3: deliberately unclamped -- not silently "fixed"
            };
            // The NAMED action-group list, shaped exactly as KspHost's
            // main-thread capture writes it from the elected backend.
            var rawGroups = new List<object?>();
            for (var i = 1; i <= 10; i++)
            {
                rawGroups.Add(new Dictionary<string, object?>
                {
                    ["index"] = i,
                    ["name"] = "AG" + i,
                    ["state"] = i % 2 == 0,
                });
            }
            control["actionGroups"] = rawGroups;

            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, control: control);

            var vesselControl = VesselViewProvider.BuildControl(snapshot);

            Assert.NotNull(vesselControl);
            Assert.True(vesselControl!.Sas);
            Assert.Equal(SasMode.Prograde, vesselControl.SasMode);
            Assert.Equal(SpeedDisplayMode.Surface, vesselControl.SpeedMode);
            Assert.False(vesselControl.Rcs);
            Assert.True(vesselControl.Abort);
            Assert.True(vesselControl.PrecisionControl);
            Assert.Equal(2.0, vesselControl.Throttle); // NOT clamped to 1.0
            Assert.NotNull(vesselControl.ActionGroups);
            Assert.Equal(10, vesselControl.ActionGroups!.Length);
            // Identity now travels WITH each entry rather than being implied by
            // array position: that's the whole point of the retype.
            Assert.Equal(1, vesselControl.ActionGroups[0].Index);
            Assert.Equal("AG1", vesselControl.ActionGroups[0].Name);
            Assert.False(vesselControl.ActionGroups[0].State);
            Assert.Equal(2, vesselControl.ActionGroups[1].Index);
            Assert.Equal("AG2", vesselControl.ActionGroups[1].Name);
            Assert.True(vesselControl.ActionGroups[1].State);
        }

        /// <summary>
        /// A probe core with a low SAS tier holds only some modes; the list the
        /// client greys buttons by is exactly the modes the host reported, and an
        /// absent key is unknown rather than none.
        /// </summary>
        [Fact]
        public void BuildControlCarriesTheSasModesTheCraftCanHold()
        {
            VesselControl? Build(Dictionary<string, object?> control) =>
                VesselViewProvider.BuildControl(SnapshotWith(
                    identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                    control: control));

            var held = Build(new Dictionary<string, object?>
            {
                ["sasModesAvailable"] = new List<object?> { "StabilityAssist", "Prograde", "Retrograde" },
            })!;

            Assert.Equal(
                new[] { SasMode.StabilityAssist, SasMode.Prograde, SasMode.Retrograde },
                held.SasModesAvailable);
            Assert.Empty(Build(new Dictionary<string, object?> { ["sasModesAvailable"] = new List<object?>() })!.SasModesAvailable!);
            Assert.Null(Build(new Dictionary<string, object?> { ["sas"] = true })!.SasModesAvailable);
        }

        /// <summary>
        /// Armed and not armed are both answers, and an absent key is neither:
        /// null means the override could not be read, never off.
        /// </summary>
        [Fact]
        public void BuildControlCarriesFlyByWireAsArmedUnarmedOrUnknown()
        {
            VesselControl? Build(Dictionary<string, object?> control) =>
                VesselViewProvider.BuildControl(SnapshotWith(
                    identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                    control: control));

            Assert.True(Build(new Dictionary<string, object?> { ["flyByWire"] = true })!.FlyByWire);
            Assert.False(Build(new Dictionary<string, object?> { ["flyByWire"] = false })!.FlyByWire);
            Assert.Null(Build(new Dictionary<string, object?> { ["sas"] = true })!.FlyByWire);
        }

        /// <summary>
        /// The AGX-readiness guarantee, asserted against the provider rather
        /// than assumed: a backend reporting more than ten groups, with
        /// player-chosen names and a non-contiguous index range, maps through
        /// untouched. Nothing in this provider may re-impose stock's ten-ness.
        /// </summary>
        [Fact]
        public void BuildControlCarriesArbitrarilyManyNamedGroupsNotJustStocksTen()
        {
            var control = new Dictionary<string, object?>
            {
                ["actionGroups"] = new List<object?>
                {
                    new Dictionary<string, object?> { ["index"] = 3, ["name"] = "Solar Panels", ["state"] = true },
                    new Dictionary<string, object?> { ["index"] = 42, ["name"] = "Science Bay", ["state"] = false },
                    new Dictionary<string, object?> { ["index"] = 250, ["name"] = "Abort Sequence", ["state"] = true },
                },
            };

            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, control: control);

            var vesselControl = VesselViewProvider.BuildControl(snapshot);

            Assert.NotNull(vesselControl);
            Assert.Equal(3, vesselControl!.ActionGroups!.Length);
            Assert.Equal(42, vesselControl.ActionGroups[1].Index);
            Assert.Equal("Science Bay", vesselControl.ActionGroups[1].Name);
            Assert.Equal(250, vesselControl.ActionGroups[2].Index);
            Assert.Equal("Abort Sequence", vesselControl.ActionGroups[2].Name);
            Assert.True(vesselControl.ActionGroups[2].State);
        }

        /// <summary>
        /// R1(a): absent action-group data is null, never an empty list, an
        /// empty list would wrongly assert "this vessel has zero groups". Also
        /// covers a recording predating the named list, which simply has no
        /// "actionGroups" key.
        /// </summary>
        [Fact]
        public void BuildControlReportsNullActionGroupsWhenTheKeyIsAbsentNeverAnEmptyList()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                control: new Dictionary<string, object?> { ["sas"] = true });

            var vesselControl = VesselViewProvider.BuildControl(snapshot);

            Assert.NotNull(vesselControl);
            Assert.Null(vesselControl!.ActionGroups);
        }

        /// <summary>
        /// An entry with no index is skipped rather than defaulted (the index
        /// is the identity a setActionGroup command names, so an entry without
        /// one is not a group): same discipline as BuildManeuver's missing-Ut
        /// rule. A group with an index but no name still renders, falling back
        /// to the stock-style label.
        ///
        /// <para>A group with an index but no state is a different case and is
        /// kept, carrying a null <c>State</c>. It used to be skipped, back when
        /// <c>State</c> was a plain bool and there was nowhere to put "the
        /// backend knows this group and could not read it": dropping the entry
        /// folded that into the whole-tick null, which a client cannot tell
        /// from "this vessel has no such group". The three answers are now
        /// three values.</para>
        /// </summary>
        [Fact]
        public void BuildControlSkipsGroupsMissingIdentityButKeepsAnUnreadableStateAsNull()
        {
            var control = new Dictionary<string, object?>
            {
                ["actionGroups"] = new List<object?>
                {
                    new Dictionary<string, object?> { ["name"] = "no index", ["state"] = true },
                    new Dictionary<string, object?> { ["index"] = 5, ["name"] = "no state" },
                    new Dictionary<string, object?> { ["index"] = 7, ["state"] = true },
                },
            };

            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, control: control);

            var vesselControl = VesselViewProvider.BuildControl(snapshot);

            Assert.Equal(2, vesselControl!.ActionGroups!.Length);

            var unreadable = vesselControl.ActionGroups[0];
            Assert.Equal(5, unreadable.Index);
            Assert.Equal("no state", unreadable.Name);
            // Null, NOT false: false would claim the group is disengaged.
            Assert.Null(unreadable.State);

            var group = vesselControl.ActionGroups[1];
            Assert.Equal(7, group.Index);
            Assert.Equal("AG7", group.Name);
            Assert.True(group.State);
        }

        /// <summary>
        /// An explicit <c>null</c> state on the wire is the same answer as an
        /// absent one and reaches the contract as a null, never as false. This
        /// is the shape a per-group backend (AGX) actually emits: it enumerates
        /// every group and fails to read one of them.
        /// </summary>
        [Fact]
        public void BuildControlCarriesAnExplicitlyNullGroupStateThroughRatherThanDefaultingItFalse()
        {
            var control = new Dictionary<string, object?>
            {
                ["actionGroups"] = new List<object?>
                {
                    new Dictionary<string, object?> { ["index"] = 3, ["name"] = "Solar Panels", ["state"] = null },
                    new Dictionary<string, object?> { ["index"] = 4, ["name"] = "Science Bay", ["state"] = false },
                },
            };

            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, control: control);

            var vesselControl = VesselViewProvider.BuildControl(snapshot);

            Assert.Equal(2, vesselControl!.ActionGroups!.Length);
            Assert.Null(vesselControl.ActionGroups[0].State);
            Assert.Equal("Solar Panels", vesselControl.ActionGroups[0].Name);
            // The neighbour proves the distinction is carried, not collapsed.
            Assert.False(vesselControl.ActionGroups[1].State);
        }

        [Fact]
        public void BuildControlLeavesEveryFieldNullWhenControlGroupIsEmptyNeverASentinel()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                control: new Dictionary<string, object?>());

            var control = VesselViewProvider.BuildControl(snapshot);

            Assert.NotNull(control); // vessel present -> record present
            Assert.Null(control!.Sas);
            Assert.Null(control.SasMode);
            Assert.Null(control.Abort);
            Assert.Null(control.Throttle);
            Assert.Null(control.ActionGroups);
        }


        [Theory]
        [InlineData("OnRails", PhysicsMode.OnRails)]
        [InlineData("Packed", PhysicsMode.Packed)]
        [InlineData("Unpacked", PhysicsMode.Unpacked)]
        public void BuildPhysicsModeMapsRawStringToEnum(string raw, PhysicsMode expected)
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                physics: new Dictionary<string, object?> { ["mode"] = raw });

            var physics = VesselViewProvider.BuildPhysicsMode(snapshot);

            Assert.NotNull(physics);
            Assert.Equal(expected, physics!.Mode);
            Assert.Equal("vessel:" + VesselGuid, physics.Meta.Source);
        }

        /// <summary>
        /// The orbit's quality is the craft's own: Loaded only while KSP simulates it
        /// (loaded and unpacked), when its elements are osculating rather than a coast.
        /// A loaded but packed craft, including a landed one whose orbit driver is idle,
        /// and a craft that is not loaded at all, are on rails.
        /// </summary>
        [Theory]
        [InlineData("Unpacked", Quality.Loaded)]
        [InlineData("Packed", Quality.OnRails)]
        [InlineData("OnRails", Quality.OnRails)]
        [InlineData(null, Quality.OnRails)]
        public void TheOrbitCarriesTheCraftsOwnQuality(string? mode, Quality expected)
        {
            var vessel = new Dictionary<string, object?>();
            if (mode != null)
            {
                vessel["physics"] = new Dictionary<string, object?> { ["mode"] = mode };
            }

            Assert.Equal(expected, VesselViewProvider.QualityOf(vessel));
        }

        [Fact]
        public void BuildPhysicsModeFallsBackToUnknownForUnrecognizedRawValue()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                physics: new Dictionary<string, object?> { ["mode"] = "SomethingNew" });

            var physics = VesselViewProvider.BuildPhysicsMode(snapshot);

            Assert.NotNull(physics);
            Assert.Equal(PhysicsMode.Unknown, physics!.Mode);
        }

        [Fact]
        public void BuildPhysicsModeIsNullWhenPhysicsGroupAbsent()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildPhysicsMode(snapshot));
        }

        [Fact]
        public void BuildPhysicsModeIsNullWhenNoVessel()
        {
            var snapshot = new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() };

            Assert.Null(VesselViewProvider.BuildPhysicsMode(snapshot));
        }

        [Fact]
        public void BuildPhysicsModeWireFlattensModeToIntAndCarriesMeta()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                physics: new Dictionary<string, object?> { ["mode"] = "Unpacked" });

            var wire = VesselViewProvider.BuildPhysicsModeWire(snapshot);
            var wireDict = Assert.IsType<Dictionary<string, object?>>(wire);

            Assert.Equal((int)PhysicsMode.Unpacked, wireDict["mode"]);
            var metaDict = Assert.IsType<Dictionary<string, object?>>(wireDict["meta"]);
            Assert.Equal("vessel:" + VesselGuid, metaDict["source"]);
        }


        [Fact]
        public void BuildCommsMapsTypedControlStateEnum()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                comms: new Dictionary<string, object?> { ["connected"] = true, ["signalStrength"] = 0.85, ["controlState"] = "Full" });

            var comms = VesselViewProvider.BuildComms(snapshot);

            Assert.NotNull(comms);
            Assert.True(comms!.Connected);
            Assert.Equal(0.85, comms.SignalStrength);
            Assert.Equal(ControlState.Full, comms.ControlState);
        }

        [Theory]
        [InlineData("RangeFraction", SignalQuantity.RangeFraction)]
        [InlineData("DataRateHeadroom", SignalQuantity.DataRateHeadroom)]
        [InlineData(null, SignalQuantity.Unknown)]
        [InlineData("nothing", SignalQuantity.Unknown)]
        public void BuildCommsSaysWhichQuantityTheStrengthIsAndUnknownWhereNothingSaid(string? raw, SignalQuantity expected)
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                comms: new Dictionary<string, object?>
                {
                    ["connected"] = true,
                    ["signalStrength"] = 0.85,
                    ["signalQuantity"] = raw,
                    ["controlState"] = "Full",
                });

            Assert.Equal(expected, VesselViewProvider.BuildComms(snapshot)!.SignalQuantity);
        }

        [Fact]
        public void BuildCommsReturnsNullWhenVesselHasNoConnectionNeverAFakeZeroReading()
        {
            // KspHost.BuildComms returns null outright when vessel.connection
            // is null -- M-4: never a 0/0d disconnected-looking reading.
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildComms(snapshot));
        }


        [Fact]
        public void BuildPropulsionMapsMassAndThrustTheTwrInputs()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                propulsion: new Dictionary<string, object?>
                {
                    ["totalMass"] = 12.5,
                    ["dryMass"] = 8.0,
                    ["currentThrust"] = 200.0,
                    ["availableThrust"] = 250.0,
                });

            var propulsion = VesselViewProvider.BuildPropulsion(snapshot);

            Assert.NotNull(propulsion);
            Assert.Equal(12.5, propulsion!.TotalMass);
            Assert.Equal(8.0, propulsion.DryMass);
            Assert.Equal(200.0, propulsion.CurrentThrust);
            Assert.Equal(250.0, propulsion.AvailableThrust);
        }

        [Fact]
        public void BuildPropulsionCarriesTheMassFlowABurnIsPredictedFrom()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                propulsion: new Dictionary<string, object?>
                {
                    ["totalMass"] = 12.5,
                    ["dryMass"] = 8.0,
                    ["currentThrust"] = 200.0,
                    ["availableThrust"] = 250.0,
                    ["massFlow"] = 65.3,
                });

            var propulsion = VesselViewProvider.BuildPropulsion(snapshot);

            Assert.Equal(65.3, propulsion!.MassFlow);
            Assert.Equal(65.3, ((Dictionary<string, object?>)VesselViewProvider.BuildPropulsionWire(snapshot)!)["massFlow"]);
        }

        [Fact]
        public void BuildPropulsionLeavesAnUnreadableMassFlowNullRatherThanZero()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                propulsion: new Dictionary<string, object?>
                {
                    ["totalMass"] = 12.5,
                    ["dryMass"] = 8.0,
                    ["currentThrust"] = 0.0,
                    ["availableThrust"] = 0.0,
                    ["massFlow"] = null,
                });

            var propulsion = VesselViewProvider.BuildPropulsion(snapshot);

            Assert.NotNull(propulsion);
            Assert.Null(propulsion!.MassFlow);
        }

        [Theory]
        [InlineData(false, false)]
        [InlineData(true, true)]
        [InlineData(null, true)]
        public void BuildPropulsionSaysWhetherTheAvailableThrustIsKnown(bool? read, bool known)
        {
            var group = new Dictionary<string, object?>
            {
                ["totalMass"] = 12.5,
                ["dryMass"] = 8.0,
                ["currentThrust"] = 0.0,
                ["availableThrust"] = 0.0,
            };
            if (read.HasValue)
            {
                group["availableThrustKnown"] = read.Value;
            }
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                propulsion: group);

            var wire = (Dictionary<string, object?>)VesselViewProvider.BuildPropulsionWire(snapshot)!;

            Assert.Equal(0.0, wire["availableThrust"]);
            Assert.Equal(known, wire["availableThrustKnown"]);
        }

        [Fact]
        public void BuildPropulsionReturnsNullWhenGroupIsMissing()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildPropulsion(snapshot));
        }


        [Fact]
        public void BuildManeuverMapsNamedDvComponentsImpossibleToMisOrder()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["ut"] = 12345.0, ["dvRadial"] = 1.0, ["dvNormal"] = 2.0, ["dvPrograde"] = 300.0, ["dvTotal"] = 300.02 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            var node = Assert.Single(maneuver!.Nodes);
            Assert.Equal(12345.0, node.Ut);
            Assert.Equal(1.0, node.DvRadial);
            Assert.Equal(2.0, node.DvNormal);
            Assert.Equal(300.0, node.DvPrograde);
            Assert.Equal(300.02, node.DvTotal);
        }

        [Fact]
        public void BuildManeuverCarriesWhatTheNodeHasLeftApartFromItsPlannedTotal()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["ut"] = 12345.0, ["dvPrograde"] = 848.9, ["dvTotal"] = 848.9, ["dvRemaining"] = 7.7 },
                    new Dictionary<string, object?> { ["ut"] = 22345.0, ["dvPrograde"] = 20.0, ["dvTotal"] = 20.0 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            Assert.Equal(2, maneuver!.Nodes.Count);
            Assert.Equal(848.9, maneuver.Nodes[0].DvTotal);
            Assert.Equal(7.7, maneuver.Nodes[0].DvRemaining);
            Assert.Null(maneuver.Nodes[1].DvRemaining);
        }

        [Fact]
        public void BuildManeuverMapsEachNodesPostBurnPatchChain()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["ut"] = 12345.0,
                        ["dvRadial"] = 1.0,
                        ["dvNormal"] = 2.0,
                        ["dvPrograde"] = 300.0,
                        ["dvTotal"] = 300.02,
                        ["patches"] = new List<object?>
                        {
                            new Dictionary<string, object?>
                            {
                                ["sma"] = 800_000.0,
                                ["ecc"] = 0.02,
                                ["inc"] = 5.0,
                                ["lan"] = 10.0,
                                ["argPe"] = 20.0,
                                ["meanAnomalyAtEpoch"] = 0.0,
                                ["epoch"] = 12345.0,
                                ["period"] = 3000.0,
                                ["startUt"] = 12345.0,
                                ["endUt"] = 15345.0,
                                // The FIRST post-burn patch starts with a
                                // MANEUVER transition -- BuildOrbitPatchChain
                                // walks from node.nextPatch, not the vessel's
                                // pre-burn orbit.
                                ["patchStartTransition"] = "MANEUVER",
                                ["patchEndTransition"] = "FINAL",
                                ["peA"] = 100_000.0,
                                ["apA"] = 260_000.0,
                                ["semiLatusRectum"] = 790_000.0,
                                ["semiMinorAxis"] = 795_000.0,
                                ["referenceBody"] = "Kerbin",
                                ["closestEncounterBody"] = null,
                            },
                        },
                    },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            var node = Assert.Single(maneuver!.Nodes);
            var patch = Assert.Single(node.Patches);
            Assert.Equal(800_000.0, patch.Sma);
            Assert.Equal(TransitionType.Maneuver, patch.PatchStartTransition);
            Assert.Equal(TransitionType.Final, patch.PatchEndTransition);
            Assert.Equal("Kerbin", patch.ReferenceBody);
        }

        /// <summary>
        /// A patch must be propagable from what it carries. `Mu` and the body
        /// index are what make it so: without them a consumer had to resolve
        /// `ReferenceBody` through `trackingStation.bodies` before it could use a patch
        /// at all, which a vessel's own orbit has never needed.
        /// </summary>
        [Fact]
        public void BuildManeuverCarriesEachPatchesOwnMuAndBodyIndexSoItNeedsNoBodyLookup()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["ut"] = 12345.0,
                        ["patches"] = new List<object?> { PatchRaw(mu: 3.5316e12, bodyIndex: 1, encounterIndex: 2) },
                    },
                });

            var patch = Assert.Single(Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes).Patches);
            Assert.Equal(3.5316e12, patch.Mu);
            Assert.Equal(1, patch.ReferenceBodyIndex);
            Assert.Equal(2, patch.ClosestEncounterBodyIndex);
        }

        /// <summary>
        /// A patch off a recording captured before those three fields existed
        /// still maps, and reports them absent rather than defaulted. 0 is a
        /// real body index (the star), so a defaulted index would read as a
        /// confident wrong answer.
        /// </summary>
        [Fact]
        public void BuildManeuverLeavesMuAndBodyIndexNullOnAPatchRecordedBeforeTheyExisted()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["ut"] = 12345.0,
                        ["patches"] = new List<object?> { PatchRaw(mu: null, bodyIndex: null, encounterIndex: null) },
                    },
                });

            var patch = Assert.Single(Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes).Patches);
            Assert.Null(patch.Mu);
            Assert.Null(patch.ReferenceBodyIndex);
            Assert.Null(patch.ClosestEncounterBodyIndex);
            // Everything that predates them still maps, so an old recording
            // loses nothing by not carrying them.
            Assert.Equal(800_000.0, patch.Sma);
            Assert.Equal("Kerbin", patch.ReferenceBody);
        }

        /// <summary>
        /// An element KSP left undefined is sent as null and the patch is kept,
        /// rather than the patch being dropped from the chain (which shifts every
        /// index after it) or 0 standing in for the element. A reader that
        /// propagates the patch declines to when it finds the null.
        /// </summary>
        [Theory]
        [InlineData("lan")]
        [InlineData("argPe")]
        [InlineData("meanAnomalyAtEpoch")]
        public void BuildManeuverKeepsAPatchWithAnUndefinedElementAndSendsItAsNull(string missing)
        {
            var raw = PatchRaw(mu: 3.5316e12, bodyIndex: 1, encounterIndex: 2);
            raw.Remove(missing);
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["ut"] = 12345.0,
                        ["patches"] = new List<object?> { raw },
                    },
                });

            var patch = Assert.Single(Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes).Patches);
            Assert.Equal(800_000.0, patch.Sma);
            Assert.Null(missing switch
            {
                "lan" => patch.Lan,
                "argPe" => patch.ArgPe,
                _ => patch.MeanAnomalyAtEpoch,
            });
        }

        /// <summary>
        /// A finite burn's two instants survive the mapper. Both nullable, and
        /// both absent rather than substituted whenever nothing supplies a
        /// burn-duration model.
        /// </summary>
        [Fact]
        public void BuildManeuverCarriesTheIgnitionAndCutoffInstantsOfAFiniteBurn()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?>
                    {
                        ["ut"] = 12345.0,
                        ["ignitionUt"] = 12325.0,
                        ["cutoffUt"] = 12368.0,
                        ["frame"] = "RadialNormalPrograde",
                    },
                });

            var node = Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes);
            Assert.Equal(12325.0, node.IgnitionUt);
            Assert.Equal(12368.0, node.CutoffUt);
            Assert.Equal(ManeuverFrame.RadialNormalPrograde, node.Frame);
            // Not the midpoint of the other two, and deliberately so: the
            // symmetry holds only while mass is constant.
            Assert.Equal(12345.0, node.Ut);
        }

        /// <summary>
        /// An unmodelled duration reports absent, never a zero-length burn at
        /// <c>Ut</c>. Collapsing them would make "we do not know when to light
        /// the engines" indistinguishable from "this burn is instantaneous".
        /// </summary>
        [Fact]
        public void BuildManeuverLeavesTheBurnInstantsNullWhenNothingModelsADuration()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["ut"] = 12345.0, ["dvPrograde"] = 100.0 },
                });

            var node = Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes);
            Assert.Null(node.IgnitionUt);
            Assert.Null(node.CutoffUt);
            Assert.NotEqual(node.Ut, node.IgnitionUt);
        }

        /// <summary>
        /// Absent and unrecognised are different facts about the frame, and
        /// only the second is a reason to distrust the delta-v components.
        /// </summary>
        [Theory]
        [InlineData(null, null)]
        [InlineData("RadialNormalPrograde", ManeuverFrame.RadialNormalPrograde)]
        [InlineData("something-a-later-provider-invented", ManeuverFrame.Unknown)]
        public void BuildManeuverDistinguishesAnAbsentFrameFromAnUnrecognisedOne(
            string? raw, ManeuverFrame? expected)
        {
            var rawNode = new Dictionary<string, object?> { ["ut"] = 12345.0 };
            if (raw != null) rawNode["frame"] = raw;
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?> { rawNode });

            var node = Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes);
            Assert.Equal(expected, node.Frame);
        }

        /// <summary>
        /// "No planner" and "a planner with nothing queued" both arrive as an
        /// empty node list and must stay tellable apart, because stock reaches
        /// the first on its own: an un-upgraded Tracking Station leaves
        /// <c>patchedConicSolver</c> null. The planner id is what carries it.
        /// </summary>
        [Fact]
        public void BuildManeuverTellsNoPlannerApartFromAPlannerWithNothingQueued()
        {
            var noPlanner = VesselViewProvider.BuildManeuver(
                SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }));

            Assert.NotNull(noPlanner);
            Assert.Empty(noPlanner!.Nodes);
            Assert.Null(noPlanner.Planner);

            var emptyPlan = VesselViewProvider.BuildManeuver(
                SnapshotWith(
                    identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                    maneuverPlanner: "stock-patched-conic"));

            Assert.NotNull(emptyPlan);
            Assert.Empty(emptyPlan!.Nodes);
            Assert.Equal("stock-patched-conic", emptyPlan.Planner);
        }

        /// <summary>A minimal raw patch carrying every field the mapper requires.</summary>
        private static Dictionary<string, object?> PatchRaw(double? mu, int? bodyIndex, int? encounterIndex)
        {
            var patch = new Dictionary<string, object?>
            {
                ["sma"] = 800_000.0,
                ["ecc"] = 0.02,
                ["inc"] = 5.0,
                ["lan"] = 10.0,
                ["argPe"] = 20.0,
                ["meanAnomalyAtEpoch"] = 0.0,
                ["epoch"] = 12345.0,
                ["period"] = 3000.0,
                ["startUt"] = 12345.0,
                ["endUt"] = 15345.0,
                ["patchStartTransition"] = "MANEUVER",
                ["patchEndTransition"] = "FINAL",
                ["peA"] = 100_000.0,
                ["apA"] = 260_000.0,
                ["semiLatusRectum"] = 790_000.0,
                ["semiMinorAxis"] = 795_000.0,
                ["referenceBody"] = "Kerbin",
                ["closestEncounterBody"] = encounterIndex == null ? null : "Mun",
            };
            // Omitted entirely rather than set to null, which is the shape a
            // pre-existing recording actually has.
            if (mu != null) patch["mu"] = mu.Value;
            if (bodyIndex != null) patch["referenceBodyIndex"] = bodyIndex.Value;
            if (encounterIndex != null) patch["closestEncounterBodyIndex"] = encounterIndex.Value;
            return patch;
        }

        [Fact]
        public void BuildManeuverDefaultsANodesPatchesToAnEmptyListWhenTheSolverHasntResolvedThemYet()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["ut"] = 12345.0 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            var node = Assert.Single(maneuver!.Nodes);
            Assert.Empty(node.Patches);
        }

        [Fact]
        public void BuildManeuverNormalizesNullNodesListToEmptyArrayNeverNull()
        {
            // KspHost.BuildManeuverNodes returns null for "no nodes queued" --
            // R2: the mapper must normalize that to [], never propagate null.
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid }, maneuverNodesKeyPresent: true);

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            Assert.Empty(maneuver!.Nodes);
        }

        [Fact]
        public void BuildManeuverNormalizesAbsentKeyToEmptyArrayToo()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            Assert.Empty(maneuver!.Nodes);
        }

        [Fact]
        public void BuildManeuverReturnsNullOnlyWhenThereIsNoVesselAtAll()
        {
            Assert.Null(VesselViewProvider.BuildManeuver(new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() }));
        }

        // ---- Fix F: a non-finite dv component must never silently drop the
        // WHOLE node -- only that one component goes null, the rest (and the
        // node itself) are preserved. ----

        [Fact]
        public void BuildManeuverPreservesANodeWithANonFiniteDvComponentInsteadOfDroppingIt()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["ut"] = 12345.0, ["dvRadial"] = 1.0, ["dvNormal"] = double.NaN, ["dvPrograde"] = 300.0, ["dvTotal"] = 300.02 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            // Before the fix, GetDouble("dvNormal") mapping to null caused
            // the WHOLE node to be filtered out by the old "all dv fields
            // required" guard -- Nodes would be empty here.
            var node = Assert.Single(maneuver!.Nodes);
            Assert.Equal(12345.0, node.Ut);
            Assert.Equal(1.0, node.DvRadial);
            Assert.Null(node.DvNormal); // the non-finite component -> null, never NaN, never a dropped node
            Assert.Equal(300.0, node.DvPrograde);
            Assert.Equal(300.02, node.DvTotal);
        }

        [Fact]
        public void BuildManeuverStillDropsANodeMissingItsRequiredUt()
        {
            // Ut is the one field a node can't do without -- it's the whole
            // reason the node exists (when to burn). Every dv component is
            // now individually optional (Fix F), but Ut alone remains fatal
            // to the node, same as before.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["dvRadial"] = 1.0, ["dvNormal"] = 2.0, ["dvPrograde"] = 300.0, ["dvTotal"] = 300.02 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.NotNull(maneuver);
            Assert.Empty(maneuver!.Nodes);
        }

        // M3 R3: maneuver-node stable id

        [Fact]
        public void BuildManeuverMapsTheRawIdFieldOntoTheTypedNode()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["id"] = "node-abc-123", ["ut"] = 12345.0 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            var node = Assert.Single(maneuver!.Nodes);
            Assert.Equal("node-abc-123", node.Id);
        }

        [Fact]
        public void BuildManeuverDistinguishesTwoNodesByIdEvenWithIdenticalDv()
        {
            // The whole point of a stable id is telling nodes apart when
            // everything else (Ut aside) is the same -- proves the mapper
            // doesn't collapse/dedupe on any other field.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["id"] = "node-1", ["ut"] = 100.0, ["dvPrograde"] = 50.0 },
                    new Dictionary<string, object?> { ["id"] = "node-2", ["ut"] = 200.0, ["dvPrograde"] = 50.0 },
                });

            var maneuver = VesselViewProvider.BuildManeuver(snapshot);

            Assert.Equal(2, maneuver!.Nodes.Count);
            Assert.Equal(new[] { "node-1", "node-2" }, maneuver.Nodes.Select(n => n.Id));
        }

        [Fact]
        public void BuildManeuverDefaultsIdToEmptyStringForAPreExistingRecordingWithNoIdField()
        {
            // A recording captured before this field existed simply has no
            // "id" key in its raw node dict -- must not throw, and must not
            // fabricate a fake id; "" is the documented pre-M3-R3 sentinel
            // (ManeuverNode.Id's doc comment), distinguishable from any real
            // GUID-shaped id a live capture always assigns.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                maneuverNodes: new List<object?>
                {
                    new Dictionary<string, object?> { ["ut"] = 12345.0 },
                });

            var node = Assert.Single(VesselViewProvider.BuildManeuver(snapshot)!.Nodes);
            Assert.Equal("", node.Id);
        }


        [Fact]
        public void BuildTargetMapsOneVec3ShapeForVesselTarget()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Munar Relay",
                    ["type"] = "Relay", // a VesselType-shaped string -> classified as Vessel
                    ["relativePosition"] = new[] { 10.0, 20.0, 30.0 },
                    ["relativeVelocity"] = new[] { 1.0, 2.0, 3.0 },
                });

            var target = VesselViewProvider.BuildTarget(snapshot);

            Assert.NotNull(target);
            Assert.Equal("Munar Relay", target!.Name);
            Assert.Equal(TargetKind.Vessel, target.Kind);
            Assert.Equal(10.0, target.RelativePosition!.X);
            Assert.Equal(1.0, target.RelativeVelocity!.X);
            Assert.Null(target.Orbit);
        }

        [Fact]
        public void BuildTargetClassifiesCelestialBodyAndOtherKinds()
        {
            var bodySnapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Mun",
                    ["type"] = "CelestialBody",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                });
            Assert.Equal(TargetKind.Body, VesselViewProvider.BuildTarget(bodySnapshot)!.Kind);

            var otherSnapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Docking Port",
                    ["type"] = "ModuleDockingNode",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                });
            Assert.Equal(TargetKind.Other, VesselViewProvider.BuildTarget(otherSnapshot)!.Kind);
        }

        [Fact]
        public void BuildTargetMapsNestedOrbitReusingVesselOrbitForSingleViewTimePropagation()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Munar Relay",
                    ["type"] = "Relay",
                    ["relativeVelocity"] = new[] { 1.0, 2.0, 3.0 },
                    ["orbit"] = new Dictionary<string, object?>
                    {
                        ["sma"] = 800_000.0,
                        ["ecc"] = 0.0,
                        ["inc"] = 0.0,
                        ["lan"] = 0.0,
                        ["argPe"] = 0.0,
                        ["meanAnomalyAtEpoch"] = 0.0,
                        ["epoch"] = 0.0,
                        ["mu"] = 3.5316e12,
                        ["referenceBody"] = "Kerbin",
                    },
                },
                bodies: KerbinAndMun());

            var target = VesselViewProvider.BuildTarget(snapshot);

            Assert.NotNull(target!.Orbit);
            Assert.Equal(800_000.0, target.Orbit!.Sma);
            Assert.Equal(1, target.Orbit.ReferenceBodyIndex);
        }

        [Fact]
        public void BuildTargetMapsClosestApproachWhenTheSolverStampedIt()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Munar Relay",
                    ["type"] = "Relay",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                    ["closestApproach"] = new Dictionary<string, object?>
                    {
                        ["time"] = 123456.0,
                        ["distance"] = 8420.0,
                        ["trajectoryKind"] = (int)TrajectoryKind.Analytic,
                    },
                });

            var target = VesselViewProvider.BuildTarget(snapshot)!;

            Assert.NotNull(target.ClosestApproach);
            Assert.Equal(123456.0, target.ClosestApproach!.Time);
            Assert.Equal(8420.0, target.ClosestApproach.Distance);
            Assert.Equal(TrajectoryKind.Analytic, target.ClosestApproach.TrajectoryKind);
        }

        [Fact]
        public void BuildTargetLeavesClosestApproachNullWhenTheSolverReportedNoEncounter()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Munar Relay",
                    ["type"] = "Relay",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                });

            Assert.Null(VesselViewProvider.BuildTarget(snapshot)!.ClosestApproach);
        }

        [Fact]
        public void BuildTargetReturnsNullWhenNothingTargetedTheCommonCase()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildTarget(snapshot));
        }

        // M3 R3: target's own stable id

        [Fact]
        public void BuildTargetMapsVesselIdOnlyForAVesselKindTarget()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Munar Relay",
                    ["type"] = "Relay",
                    ["targetVesselId"] = "22222222-3333-4444-5555-666666666666",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                });

            var target = VesselViewProvider.BuildTarget(snapshot)!;

            Assert.Equal(TargetKind.Vessel, target.Kind);
            Assert.Equal("22222222-3333-4444-5555-666666666666", target.VesselId);
            Assert.Null(target.BodyIndex);
        }

        [Fact]
        public void BuildTargetResolvesBodyIndexOnlyForABodyKindTarget()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Mun",
                    ["type"] = "CelestialBody",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                },
                bodies: KerbinAndMun());

            var target = VesselViewProvider.BuildTarget(snapshot)!;

            Assert.Equal(TargetKind.Body, target.Kind);
            Assert.Null(target.VesselId);
            Assert.Equal(2, target.BodyIndex); // "Mun" -> index 2 per KerbinAndMun()
        }

        [Fact]
        public void BuildTargetClassifiesPartAndMapsPartIdAndOwningVesselId()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Clamp-O-Tron Sr.",
                    ["type"] = "Part", // producer marks a docking-port target as Part
                    ["targetVesselId"] = "77777777-8888-9999-aaaa-bbbbbbbbbbbb",
                    ["partId"] = 4242.0,
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                });

            var target = VesselViewProvider.BuildTarget(snapshot)!;

            Assert.Equal(TargetKind.Part, target.Kind);
            Assert.Equal("77777777-8888-9999-aaaa-bbbbbbbbbbbb", target.VesselId);
            Assert.Equal(4242u, target.PartId);
            Assert.Null(target.BodyIndex);
        }

        [Fact]
        public void BuildTargetLeavesBothIdFieldsNullForAnOtherKindTarget()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                target: new Dictionary<string, object?>
                {
                    ["name"] = "Docking Port",
                    ["type"] = "ModuleDockingNode",
                    ["targetVesselId"] = "should-be-ignored-for-non-vessel-kind",
                    ["relativeVelocity"] = new[] { 0.0, 0.0, 0.0 },
                });

            var target = VesselViewProvider.BuildTarget(snapshot)!;

            Assert.Equal(TargetKind.Other, target.Kind);
            Assert.Null(target.VesselId);
            Assert.Null(target.BodyIndex);
        }


        [Fact]
        public void BuildDockMapsRelativeStateAndForwardDot()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                dock: new Dictionary<string, object?>
                {
                    ["relativePosition"] = new[] { 1.0, 2.0, 3.0 },
                    ["relativeVelocity"] = new[] { 0.1, 0.2, 0.3 },
                    ["distance"] = 3.74,
                    ["forwardDot"] = -0.98,
                    ["ownPortState"] = "Acquire",
                    ["targetPortState"] = "Acquire (dockee)",
                    ["targetVesselPersistentId"] = 4000000001.0,
                    ["targetPortPersistentId"] = 1234.0,
                });

            var dock = VesselViewProvider.BuildDock(snapshot);

            Assert.NotNull(dock);
            Assert.Equal(1.0, dock!.RelativePosition.X);
            Assert.Equal(0.2, dock.RelativeVelocity.Y);
            Assert.Equal(3.74, dock.Distance);
            Assert.Equal(-0.98, dock.ForwardDot);
            Assert.Equal(DockingPortState.Acquire, dock.OwnPortState);
            Assert.Equal(DockingPortState.Acquire, dock.TargetPortState);
            Assert.Equal(4000000001u, dock.TargetVesselPersistentId);
            Assert.Equal(1234u, dock.TargetPortPersistentId);
        }

        [Fact]
        public void BuildDockCarriesThePortAxesAndBothCraftsTurnReads()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                dock: new Dictionary<string, object?>
                {
                    ["relativePosition"] = new[] { 1.0, 2.0, 3.0 },
                    ["relativeVelocity"] = new[] { 0.1, 0.2, 0.3 },
                    ["distance"] = 3.74,
                    ["ownPortRight"] = new[] { 1.0, 0.0, 0.0 },
                    ["ownPortUp"] = new[] { 0.0, 1.0, 0.0 },
                    ["ownPortForward"] = new[] { 0.0, 0.0, 1.0 },
                    ["targetLoaded"] = true,
                    ["targetSasOn"] = true,
                    ["targetSasMode"] = "StabilityAssist",
                    ["targetTranslating"] = false,
                });

            var dock = VesselViewProvider.BuildDock(snapshot);

            Assert.NotNull(dock);
            Assert.Equal(1.0, dock!.OwnPortRight!.X);
            Assert.Equal(1.0, dock.OwnPortUp!.Y);
            Assert.Equal(1.0, dock.OwnPortForward!.Z);
            Assert.True(dock.TargetLoaded);
            Assert.True(dock.TargetSasOn);
            Assert.Equal(SasMode.StabilityAssist, dock.TargetSasMode);
            Assert.False(dock.TargetTranslating);
        }

        [Fact]
        public void BuildDockCarriesHowEachCraftTurns()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                dock: new Dictionary<string, object?>
                {
                    ["relativePosition"] = new[] { 1.0, 2.0, 3.0 },
                    ["relativeVelocity"] = new[] { 0.1, 0.2, 0.3 },
                    ["distance"] = 3.74,
                    ["targetPortForward"] = new[] { 0.0, -1.0, 0.0 },
                    ["ownAngularVelocity"] = new[] { 0.0, 1.5, 0.0 },
                    ["targetAngularVelocity"] = new[] { 2.0, 0.0, -0.5 },
                });

            var dock = VesselViewProvider.BuildDock(snapshot);

            Assert.Equal(-1.0, dock!.TargetPortForward!.Y);
            Assert.Equal(1.5, dock.OwnAngularVelocity!.Y);
            Assert.Equal(2.0, dock.TargetAngularVelocity!.X);
            Assert.Equal(-0.5, dock.TargetAngularVelocity.Z);
        }

        [Fact]
        public void BuildDockLeavesTheTargetsTurnReadsNullWhenTheGameDidNotReportThem()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                dock: new Dictionary<string, object?>
                {
                    ["relativePosition"] = new[] { 1.0, 2.0, 3.0 },
                    ["relativeVelocity"] = new[] { 0.1, 0.2, 0.3 },
                    ["distance"] = 3.74,
                    ["targetLoaded"] = false,
                });

            var dock = VesselViewProvider.BuildDock(snapshot);

            Assert.False(dock!.TargetLoaded);
            Assert.Null(dock.TargetSasOn);
            Assert.Null(dock.TargetSasMode);
            Assert.Null(dock.OwnPortForward);
            Assert.Null(dock.TargetPortForward);
            Assert.Null(dock.OwnAngularVelocity);
            Assert.Null(dock.TargetAngularVelocity);
        }

        [Fact]
        public void BuildDockReturnsNullWhenNotDockingRelevantTheCommonCase()
        {
            // KspHost.BuildDock omits the "dock" group entirely whenever
            // nothing is targeted / the target isn't a port / this vessel
            // has no free port -- the group is simply absent, same
            // whole-record-absent convention as vessel.target.
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildDock(snapshot));
        }

        [Fact]
        public void BuildDockReturnsNullOnAnyMissingRequiredField()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                dock: new Dictionary<string, object?>
                {
                    ["relativePosition"] = new[] { 1.0, 2.0, 3.0 },
                    // relativeVelocity/distance missing
                });

            Assert.Null(VesselViewProvider.BuildDock(snapshot));
        }


        [Fact]
        public void BuildSurfaceMapsBiomeLandedAtAndHeightFromTerrain()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                surface: new Dictionary<string, object?>
                {
                    ["biome"] = "Highlands",
                    ["landedAt"] = "KSC_LaunchPad",
                    ["heightFromTerrain"] = 1.25,
                });

            var surface = VesselViewProvider.BuildSurface(snapshot);

            Assert.NotNull(surface);
            Assert.Equal("Highlands", surface!.Biome);
            Assert.Equal("KSC_LaunchPad", surface.LandedAt);
            Assert.Equal(1.25, surface.HeightFromTerrain);
        }

        [Fact]
        public void BuildSurfaceLeavesFieldsIndividuallyNullRatherThanDroppingTheWholeRecord()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                surface: new Dictionary<string, object?>
                {
                    ["heightFromTerrain"] = 500.0,
                    // biome/landedAt absent -- e.g. a body with no biome map
                    // or a wild landing spot with no named site.
                });

            var surface = VesselViewProvider.BuildSurface(snapshot);

            Assert.NotNull(surface);
            Assert.Null(surface!.Biome);
            Assert.Null(surface.LandedAt);
            Assert.Equal(500.0, surface.HeightFromTerrain);
        }

        [Fact]
        public void BuildSurfaceReturnsNullWhenGroupIsAbsent()
        {
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildSurface(snapshot));
        }


        [Fact]
        public void BuildLandingMapsAtmosphereAwareScalars()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                landing: new Dictionary<string, object?>
                {
                    ["outcome"] = "atmospheric-aware",
                    ["terminalVelocity"] = 85.0,
                    ["projectedTouchdownSpeed"] = 62.0,
                    ["atmosphericTimeToImpact"] = 41.5,
                    ["descentRegime"] = "at-terminal",
                    ["parachuteState"] = "armed",
                    ["parachuteDeployment"] = "armed",
                    ["parachuteDeploySafety"] = "risky",
                    ["parachuteFullDeployAltitude"] = 1000.0,
                    ["fullDeployTouchdownSpeed"] = 8.5,
                    ["fullDeployTimeToImpact"] = 130.0,
                    ["touchdownLimit"] = 14.0,
                    ["touchdownSinkSpeed"] = 2.0,
                    ["touchdownLimitUnderParachutes"] = 7.0,
                    ["touchdownSinkLimit"] = 12.0,
                    ["upwardThrustToWeight"] = 0.9,
                    ["poweredTouchdownSpeed"] = 10.0,
                    ["poweredTimeToImpact"] = 9.5,
                });

            var landing = VesselViewProvider.BuildLanding(snapshot);

            Assert.NotNull(landing);
            Assert.Equal("atmospheric-aware", landing!.Outcome);
            Assert.Equal(14.0, landing.TouchdownLimit);
            Assert.Equal(2.0, landing.TouchdownSinkSpeed);
            Assert.Equal(7.0, landing.TouchdownLimitUnderParachutes);
            Assert.Equal(12.0, landing.TouchdownSinkLimit);
            Assert.Equal(0.9, landing.UpwardThrustToWeight);
            Assert.Equal(10.0, landing.PoweredTouchdownSpeed);
            Assert.Equal(9.5, landing.PoweredTimeToImpact);
            Assert.Equal(85.0, landing.TerminalVelocity);
            Assert.Equal(62.0, landing.ProjectedTouchdownSpeed);
            Assert.Equal(41.5, landing.AtmosphericTimeToImpact);
            Assert.Equal("at-terminal", landing.DescentRegime);
            Assert.Equal("armed", landing.ParachuteState);
            Assert.Equal("armed", landing.ParachuteDeployment);
            Assert.Equal("risky", landing.ParachuteDeploySafety);
            Assert.Equal(1000.0, landing.ParachuteFullDeployAltitude);
            Assert.Equal(8.5, landing.FullDeployTouchdownSpeed);
            Assert.Equal(130.0, landing.FullDeployTimeToImpact);
            // A group without terrain readings leaves every terrain field null.
            Assert.Null(landing.PredictedSlopeAngle);
            Assert.Null(landing.PredictedBiome);
        }

        [Fact]
        public void BuildLandingCarriesTheGroundTrackStripAsParallelArrays()
        {
            var distances = LandingGroundTrack.Distances(-3_464.0, 6_400.0);
            var elevations = new double[distances.Length];
            for (var i = 0; i < elevations.Length; i++)
            {
                elevations[i] = 100.0 + i;
            }

            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                landing: new Dictionary<string, object?>
                {
                    ["outcome"] = "terrain-assessed",
                    ["groundTrackDistances"] = distances,
                    ["groundTrackElevations"] = elevations,
                });

            var landing = VesselViewProvider.BuildLanding(snapshot);

            Assert.NotNull(landing);
            Assert.Equal(distances, landing!.GroundTrackDistances);
            Assert.Equal(elevations, landing.GroundTrackElevations);
            var wire = (IDictionary<string, object?>)VesselViewProvider.BuildLandingWire(snapshot)!;
            Assert.Equal(distances, (double[])wire["groundTrackDistances"]!);
            Assert.Equal(elevations, (double[])wire["groundTrackElevations"]!);
        }

        [Fact]
        public void BuildLandingCarriesTheSiteGridWithItsSizeWidthAndPlace()
        {
            var heights = new double[LandingSiteGrid.Size * LandingSiteGrid.Size];
            for (var i = 0; i < heights.Length; i++)
            {
                heights[i] = 100.0 + i;
            }

            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                landing: new Dictionary<string, object?>
                {
                    ["outcome"] = "terrain-assessed",
                    ["siteHeights"] = heights,
                    ["siteHeightsSize"] = LandingSiteGrid.Size,
                    ["siteHeightsExtentMeters"] = 240.0,
                    ["siteHeightsLatitude"] = 12.5,
                    ["siteHeightsLongitude"] = -70.25,
                });

            var landing = VesselViewProvider.BuildLanding(snapshot);

            Assert.NotNull(landing);
            Assert.Equal(heights, landing!.SiteHeights);
            Assert.Equal(LandingSiteGrid.Size, landing.SiteHeightsSize);
            Assert.Equal(240.0, landing.SiteHeightsExtentMeters);
            Assert.Equal(12.5, landing.SiteHeightsLatitude);
            Assert.Equal(-70.25, landing.SiteHeightsLongitude);
            var wire = (IDictionary<string, object?>)VesselViewProvider.BuildLandingWire(snapshot)!;
            Assert.Equal(heights, (double[])wire["siteHeights"]!);
            Assert.Equal(LandingSiteGrid.Size, wire["siteHeightsSize"]);
            Assert.Equal(240.0, wire["siteHeightsExtentMeters"]);
            Assert.Equal(12.5, wire["siteHeightsLatitude"]);
            Assert.Equal(-70.25, wire["siteHeightsLongitude"]);
        }

        [Fact]
        public void BuildLandingCarriesTheGridOverTheCirclesGroundAndWhereItLies()
        {
            var heights = new[] { 1.5, 2.5, 3.5, 4.5 };
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                landing: new Dictionary<string, object?>
                {
                    ["outcome"] = "terrain-assessed",
                    ["viewHeights"] = heights,
                    ["viewHeightsSize"] = 2,
                    ["viewHeightsExtentMeters"] = 90.0,
                    ["viewHeightsLatitude"] = -3.25,
                    ["viewHeightsLongitude"] = 41.5,
                });

            var landing = VesselViewProvider.BuildLanding(snapshot);

            Assert.NotNull(landing);
            Assert.Equal(heights, landing!.ViewHeights);
            Assert.Null(landing.SiteHeights);
            var wire = (IDictionary<string, object?>)VesselViewProvider.BuildLandingWire(snapshot)!;
            Assert.Equal(heights, (double[])wire["viewHeights"]!);
            Assert.Equal(2, wire["viewHeightsSize"]);
            Assert.Equal(90.0, wire["viewHeightsExtentMeters"]);
            Assert.Equal(-3.25, wire["viewHeightsLatitude"]);
            Assert.Equal(41.5, wire["viewHeightsLongitude"]);
        }

        [Fact]
        public void BuildLandingCarriesTheHorizonProfile()
        {
            var angles = new double[LandingHorizon.AzimuthCount];
            for (var i = 0; i < angles.Length; i++)
            {
                angles[i] = -80.0 + i;
            }

            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                landing: new Dictionary<string, object?>
                {
                    ["outcome"] = "terrain-assessed",
                    ["horizonAngles"] = angles,
                });

            var landing = VesselViewProvider.BuildLanding(snapshot);

            Assert.NotNull(landing);
            Assert.Equal(angles, landing!.HorizonAngles);
            var wire = (IDictionary<string, object?>)VesselViewProvider.BuildLandingWire(snapshot)!;
            Assert.Equal(angles, (double[])wire["horizonAngles"]!);
        }

        [Fact]
        public void BuildLandingReturnsNullWhenGroupIsAbsentGateClosed()
        {
            // KspHost.BuildLanding omits the "landing" group entirely when the
            // relevance gate is closed (not descending toward a solid surface).
            var snapshot = SnapshotWith(identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildLanding(snapshot));
        }


        [Fact]
        public void BuildCrewMapsCount()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["crewCount"] = 3 });

            var crew = VesselViewProvider.BuildCrew(snapshot);

            Assert.NotNull(crew);
            Assert.Equal(3, crew!.Count);
        }

        [Fact]
        public void BuildCrewSaysWhichPartEachKerbalSitsIn()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["crewCount"] = 2 },
                crew: new Dictionary<string, object?>
                {
                    ["capacity"] = 6,
                    ["members"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Bob Kerman", ["partId"] = "2660085125", ["partTitle"] = "Mk1-3 Command Pod" },
                        new Dictionary<string, object?> { ["name"] = "Valentina Kerman" },
                    },
                });

            var crew = VesselViewProvider.BuildCrew(snapshot)!;

            Assert.Equal("2660085125", crew.Crew[0].PartId);
            Assert.Equal("Mk1-3 Command Pod", crew.Crew[0].PartTitle);
            Assert.Null(crew.Crew[1].PartId);
            Assert.Null(crew.Crew[1].PartTitle);
        }

        [Fact]
        public void BuildCrewReturnsNullWhenNoVessel()
        {
            Assert.Null(VesselViewProvider.BuildCrew(new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() }));
        }

        [Fact]
        public void BuildCrewMapsCapacityAndRoster()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["crewCount"] = 2 },
                crew: new Dictionary<string, object?>
                {
                    ["capacity"] = 4,
                    ["members"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Jebediah Kerman",
                            ["trait"] = "Pilot",
                            ["experienceLevel"] = 5,
                            ["type"] = "Crew",
                            ["rosterStatus"] = "Assigned",
                        },
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Bob Kerman",
                            ["trait"] = "Scientist",
                            ["experienceLevel"] = 3,
                            ["type"] = "Crew",
                            ["rosterStatus"] = "Assigned",
                        },
                    },
                });

            var crew = VesselViewProvider.BuildCrew(snapshot);

            Assert.NotNull(crew);
            Assert.Equal(2, crew!.Count);
            Assert.Equal(4, crew.Capacity);
            Assert.Equal(2, crew.Crew.Count);

            var jeb = crew.Crew[0];
            Assert.Equal("Jebediah Kerman", jeb.Name);
            Assert.Equal("Pilot", jeb.Trait);
            Assert.Equal(5, jeb.ExperienceLevel);
            Assert.Equal("Crew", jeb.Type);
            Assert.Equal("Assigned", jeb.RosterStatus);

            Assert.Equal("Bob Kerman", crew.Crew[1].Name);
            Assert.Equal("Scientist", crew.Crew[1].Trait);
        }

        [Fact]
        public void BuildCrewKeepsCountOnlyShapeWhenRosterGroupAbsent()
        {
            // Older recorded sessions carry misc.crewCount but no dedicated
            // crew group -- the additive roster/capacity must degrade to an
            // empty roster and zero capacity, never throw or drop the record.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["crewCount"] = 3 });

            var crew = VesselViewProvider.BuildCrew(snapshot);

            Assert.NotNull(crew);
            Assert.Equal(3, crew!.Count);
            Assert.Null(crew.Capacity);
            Assert.Empty(crew.Crew);
        }

        [Fact]
        public void BuildCrewMembersLeaveFieldsIndividuallyNullRatherThanDroppingTheEntry()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["crewCount"] = 1 },
                crew: new Dictionary<string, object?>
                {
                    ["capacity"] = 1,
                    ["members"] = new List<object?>
                    {
                        new Dictionary<string, object?> { ["name"] = "Valentina Kerman" },
                    },
                });

            var crew = VesselViewProvider.BuildCrew(snapshot);

            Assert.NotNull(crew);
            var member = Assert.Single(crew!.Crew);
            Assert.Equal("Valentina Kerman", member.Name);
            Assert.Null(member.Trait);
            Assert.Null(member.ExperienceLevel);
            Assert.Null(member.Type);
            Assert.Null(member.RosterStatus);
        }

        [Fact]
        public void BuildCrewWireCarriesCapacityAndRoster()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["crewCount"] = 1 },
                crew: new Dictionary<string, object?>
                {
                    ["capacity"] = 3,
                    ["members"] = new List<object?>
                    {
                        new Dictionary<string, object?>
                        {
                            ["name"] = "Jebediah Kerman",
                            ["trait"] = "Pilot",
                            ["experienceLevel"] = 5,
                            ["type"] = "Crew",
                            ["rosterStatus"] = "Assigned",
                        },
                    },
                });

            var wire = VesselViewProvider.BuildCrewWire(snapshot);
            var wireDict = Assert.IsType<Dictionary<string, object?>>(wire);

            Assert.Equal(1, wireDict["count"]);
            Assert.Equal(3, wireDict["capacity"]);

            var roster = Assert.IsAssignableFrom<IEnumerable<object?>>(wireDict["crew"]);
            var member = Assert.IsType<Dictionary<string, object?>>(System.Linq.Enumerable.Single(roster));
            Assert.Equal("Jebediah Kerman", member["name"]);
            Assert.Equal("Pilot", member["trait"]);
            Assert.Equal(5, member["experienceLevel"]);
            Assert.Equal("Crew", member["type"]);
            Assert.Equal("Assigned", member["rosterStatus"]);
        }


        [Fact]
        public void BuildStructureMapsCurrentStageAndPartCount()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["currentStage"] = 2, ["partCount"] = 42 });

            var structure = VesselViewProvider.BuildStructure(snapshot);

            Assert.NotNull(structure);
            Assert.Equal(2, structure!.CurrentStage);
            Assert.Equal(42, structure.PartCount);
        }

        [Fact]
        public void BuildStructureLeavesPartCountNullWhenVesselHasNoParts()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                misc: new Dictionary<string, object?> { ["currentStage"] = 0 });

            var structure = VesselViewProvider.BuildStructure(snapshot);

            Assert.NotNull(structure);
            Assert.Null(structure!.PartCount);
        }


        /// <summary>
        /// A day is 21,600 seconds on stock Kerbin time and 86,400 under a
        /// planet pack or with GameSettings.KERBIN_TIME turned off, and the
        /// difference is a factor of four in every duration a consumer prints.
        /// These pin that the channel carries whatever the game said rather
        /// than anything this code believes about Kerbin.
        /// </summary>
        [Fact]
        public void BuildCalendarCarriesStockKerbinTime()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: CalendarGroup(21_600.0, 426 * 21_600.0, kerbinTime: true));

            var calendar = VesselViewProvider.BuildCalendar(snapshot);

            Assert.NotNull(calendar);
            Assert.Equal(21_600.0, calendar!.DaySeconds);
            Assert.Equal(426.0, calendar.YearSeconds / calendar.DaySeconds);
            Assert.True(calendar.KerbinTime);
            // GLOBAL, same as time.warp: the calendar has no vessel.
            Assert.Equal("game", calendar.Meta.Source);
        }

        [Fact]
        public void BuildCalendarCarriesAnEarthDayWithoutKnowingWhoChangedIt()
        {
            // RSS, or simply the stock setting turned off. Nothing in the
            // producer detects which; it reads the formatter and reports.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: CalendarGroup(86_400.0, 365 * 86_400.0, kerbinTime: false));

            var calendar = VesselViewProvider.BuildCalendar(snapshot);

            Assert.NotNull(calendar);
            Assert.Equal(86_400.0, calendar!.DaySeconds);
            Assert.Equal(365.0, calendar.YearSeconds / calendar.DaySeconds);
            Assert.False(calendar.KerbinTime);
        }

        [Fact]
        public void BuildCalendarWithoutTheGroupIsNoPayload()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid });

            Assert.Null(VesselViewProvider.BuildCalendar(snapshot));
        }

        [Theory]
        [InlineData(0.0, 9_201_600.0)]
        [InlineData(21_600.0, 0.0)]
        [InlineData(-1.0, 9_201_600.0)]
        public void BuildCalendarRefusesADayOrYearNobodyCanDivideBy(double day, double year)
        {
            // A consumer dividing by zero renders every duration as infinity,
            // which is worse than falling back to the stock calendar it
            // already assumed. No payload is the honest answer.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: CalendarGroup(day, year, kerbinTime: true));

            Assert.Null(VesselViewProvider.BuildCalendar(snapshot));
        }

        /// <summary>
        /// The anchor a real-calendar formatter carries. Absent for stock, and
        /// absent is the answer a consumer must be able to read: it is what
        /// says "this game prints Year 1 Day 1 and so should you", rather than
        /// leaving every UT to be rendered against some invented default.
        /// </summary>
        [Fact]
        public void BuildCalendarCarriesTheEpochWhenTheGameHasOne()
        {
            var group = CalendarGroup(86_400.0, 365 * 86_400.0, kerbinTime: false);
            group["epoch"] = "1951-01-01T00:00:00Z";
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: group);

            var calendar = VesselViewProvider.BuildCalendar(snapshot);

            Assert.NotNull(calendar);
            Assert.Equal("1951-01-01T00:00:00Z", calendar!.Epoch);
        }

        [Fact]
        public void BuildCalendarLeavesTheEpochNullForAGameWithoutOne()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: CalendarGroup(21_600.0, 426 * 21_600.0, kerbinTime: true));

            var calendar = VesselViewProvider.BuildCalendar(snapshot);

            Assert.NotNull(calendar);
            Assert.Null(calendar!.Epoch);
        }

        /// <summary>
        /// An empty string and an absent key both mean "no anchor". Folding
        /// them together at the boundary keeps a consumer from having to know
        /// there were ever two spellings of the same absence.
        /// </summary>
        [Fact]
        public void BuildCalendarFoldsAnEmptyEpochToNull()
        {
            var group = CalendarGroup(21_600.0, 426 * 21_600.0, kerbinTime: true);
            group["epoch"] = "";
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: group);

            Assert.Null(VesselViewProvider.BuildCalendar(snapshot)!.Epoch);
        }

        /// <summary>
        /// The epoch is never a reason to withhold the payload, unlike a day
        /// length nobody can divide by: a game with no real calendar is the
        /// common case, and its four durations are still wanted.
        /// </summary>
        [Fact]
        public void BuildCalendarStillPublishesWithNoEpoch()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: CalendarGroup(21_600.0, 426 * 21_600.0, kerbinTime: true));

            Assert.NotNull(VesselViewProvider.BuildCalendar(snapshot));
        }

        private static Dictionary<string, object?> CalendarGroup(
            double day, double year, bool kerbinTime) =>
            new Dictionary<string, object?>
            {
                ["warpRate"] = 1.0,
                ["warpRateIndex"] = 0,
                ["warpMode"] = "HIGH",
                ["paused"] = false,
                ["minuteSeconds"] = 60.0,
                ["hourSeconds"] = 3600.0,
                ["daySeconds"] = day,
                ["yearSeconds"] = year,
                ["kerbinTime"] = kerbinTime,
            };


        [Fact]
        public void BuildWarpMapsOrthogonalTypedFieldsNeverAMagicInt()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 4.0, ["warpRateIndex"] = 3, ["warpMode"] = "HIGH", ["paused"] = false });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Equal(4.0, warp!.WarpRate);
            Assert.Equal(3, warp.WarpRateIndex);
            Assert.Equal(WarpMode.High, warp.WarpMode);
            Assert.False(warp.Paused);
            // GLOBAL channel -- never attributed to the active vessel, even
            // when one happens to be present this tick (fold-in fix, M1
            // Task 3 review).
            Assert.Equal("game", warp.Meta.Source);
        }

        [Fact]
        public void BuildWarpCarriesTheInstallsOwnRateTable()
        {
            // The deck's RSS/RO ladder, not stock's. A client that cannot read
            // this has to predict what a rung means, and the only table it can
            // predict is stock's, where rung 4 is 100x rather than 10000x.
            var rates = new[] { 1.0, 10.0, 100.0, 1000.0, 10000.0, 100000.0, 1000000.0, 6000000.0 };
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 10000.0, ["warpRateIndex"] = 4, ["warpRates"] = rates, ["warpMode"] = "HIGH", ["paused"] = false });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Equal(rates, warp!.WarpRates);
            Assert.Equal(10000.0, warp.WarpRates![warp.WarpRateIndex]);
        }

        [Fact]
        public void BuildWarpCarriesTheHighestRungTheGameAllowsNow()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 40.0, ["warpRateIndex"] = 5, ["maxWarpRateIndex"] = 3, ["warpMode"] = "HIGH", ["paused"] = false });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Equal(3, warp!.MaxWarpRateIndex);
        }

        [Fact]
        public void BuildWarpLeavesTheHighestAllowedRungNullWhenTheGameCannotSayWhatItIs()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 1.0, ["warpRateIndex"] = 0, ["warpMode"] = "HIGH", ["paused"] = false });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Null(warp!.MaxWarpRateIndex);
        }

        [Fact]
        public void BuildWarpLeavesTheRateTableNullRatherThanGuessingAtStocks()
        {
            // A game with no warp controller to read the table off. Null is the
            // whole answer: a stock table substituted here would be
            // indistinguishable from knowledge at the point a client uses it.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 1.0, ["warpRateIndex"] = 0, ["warpMode"] = "HIGH", ["paused"] = false });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Null(warp!.WarpRates);
        }

        /// <summary>
        /// The spacing the sample gate leaves at the snapshot's own rate: one
        /// UT second at 1x, and at 100,000x a tenth of a real second of game
        /// time, five of its 2000 UT ticks, because that is how long the gate
        /// waits there.
        /// </summary>
        [Theory]
        [InlineData(1.0, 0.02, 1.0)]
        [InlineData(100000.0, 2000.0, 10000.0)]
        public void BuildWarpStatesTheSampleSpacingTheRateAndTickAllow(double warpRate, double tickUt, double expected)
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = warpRate, ["warpRateIndex"] = 7, ["warpMode"] = "HIGH", ["paused"] = false, ["tickUt"] = tickUt });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Equal(expected, warp!.ObservationQuantumUt);
            Assert.Equal(1.0, warp.SampleIntervalUt);
        }

        [Fact]
        public void BuildWarpLeavesTheSpacingNullWhereNoTickWasReported()
        {
            // A recording made before the host reported its step. The sampling
            // interval is not a stand-in: it would claim one-second sampling
            // for a span that may have been warped.
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 1.0, ["warpRateIndex"] = 0, ["warpMode"] = "HIGH", ["paused"] = false });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Null(warp!.ObservationQuantumUt);
        }

        [Fact]
        public void BuildWarpMapsPausedOrthogonallyFromWarpMode()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid },
                time: new Dictionary<string, object?> { ["warpRate"] = 1.0, ["warpRateIndex"] = 0, ["warpMode"] = "LOW", ["paused"] = true });

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.True(warp!.Paused);
            Assert.Equal(WarpMode.Low, warp.WarpMode);
        }

        [Fact]
        public void BuildWarpEmitsWithNoActiveVesselAndIsNotAttributedToOne()
        {
            // Fold-in fix (M1 Task 3 review): time.warp is GLOBAL game state
            // (Gonogo.KSP.KspHost.BuildTime reads it unconditionally) -- it
            // must emit at the Space Center / tracking station too, not just
            // in flight. An earlier draft gated this on active-vessel
            // presence (returning null here); that silenced the channel
            // exactly where warp control matters most.
            var snapshot = new KspSnapshot
            {
                Ut = 42.0,
                Values = new Dictionary<string, object?>
                {
                    ["time"] = new Dictionary<string, object?> { ["warpRate"] = 1.0, ["warpRateIndex"] = 0, ["warpMode"] = "HIGH", ["paused"] = false },
                },
            };

            var warp = VesselViewProvider.BuildWarp(snapshot);

            Assert.NotNull(warp);
            Assert.Equal(1.0, warp!.WarpRate);
            // NOTE: no ValidAt assertion here (Fix C) -- PayloadMeta no
            // longer carries it; see the "payload meta is slim" tests below.
            // Not "vessel:<guid>" -- there is no vessel to attribute this to,
            // and the channel must not pretend otherwise.
            Assert.Equal("game", warp.Meta.Source);
        }

        [Fact]
        public void BuildWarpReturnsNullOnlyWhenTimeGroupItselfIsAbsent()
        {
            var snapshot = new KspSnapshot { Ut = 0.0, Values = new Dictionary<string, object?>() };

            Assert.Null(VesselViewProvider.BuildWarp(snapshot));
        }

        // ----------------------------------------------------------------
        // ParseSituation -- table-driven over EVERY raw string the private
        // switch handles, so a typo'd literal (which would silently degrade
        // to Situation.Unknown) can't hide untested. Exercised through the
        // public BuildIdentity surface since ParseSituation itself is
        // private.
        // ----------------------------------------------------------------

        public static IEnumerable<object?[]> SituationCases()
        {
            yield return new object?[] { "LANDED", Situation.Landed };
            yield return new object?[] { "SPLASHED", Situation.Splashed };
            yield return new object?[] { "PRELAUNCH", Situation.PreLaunch };
            yield return new object?[] { "ORBITING", Situation.Orbiting };
            yield return new object?[] { "ESCAPING", Situation.Escaping };
            yield return new object?[] { "FLYING", Situation.Flying };
            yield return new object?[] { "SUB_ORBITAL", Situation.SubOrbital };
            yield return new object?[] { "DOCKED", Situation.Docked };
            yield return new object?[] { "SOME_TYPO_OR_FUTURE_VALUE", Situation.Unknown };
            yield return new object?[] { null, Situation.Unknown };
        }

        [Theory]
        [MemberData(nameof(SituationCases))]
        public void BuildIdentityMapsEveryRawSituationStringToItsTypedEnumValue(string? raw, Situation expected)
        {
            var identityGroup = new Dictionary<string, object?> { ["id"] = VesselGuid };
            if (raw != null)
            {
                identityGroup["situation"] = raw;
            }
            var snapshot = SnapshotWith(identity: identityGroup);

            var identity = VesselViewProvider.BuildIdentity(snapshot);

            Assert.Equal(expected, identity!.Situation);
        }

        // ----------------------------------------------------------------
        // Fix 2: POCO <-> ToWire drift guard. Reflection-based so a future
        // POCO field added without updating the corresponding private
        // ToWire(...) flattening method fails LOUDLY here instead of
        // silently vanishing off the wire -- see VesselViewProvider's class
        // doc comment on why ToWire exists at all (JsonWriter can't
        // serialize an arbitrary POCO directly).
        // ----------------------------------------------------------------

        public static IEnumerable<object[]> PocoToWireFixtures()
        {
            // PayloadMeta (Fix C), not the full envelope Meta -- these are
            // PAYLOAD POCOs (VesselOrbit.Meta etc.), which only ever carry
            // source (and quality on the orbit); seq/deliveredAt/vantage/validAt live solely on
            // the envelope Meta Sitrep.Core.Courier stamps.
            var meta = new PayloadMeta
            {
                Source = "vessel:" + VesselGuid,
            };

            yield return new object[]
            {
                new VesselIdentity
                {
                    VesselId = VesselGuid,
                    Name = "Kerbal X",
                    VesselType = VesselType.Ship,
                    Situation = Situation.Orbiting,
                    ParentBodyIndex = 1,
                    LaunchUt = 40.0,
                    Meta = meta,
                },
            };

            yield return new object[]
            {
                new VesselOrbit
                {
                    ReferenceBodyIndex = 1,
                    Sma = 700_000.0,
                    Ecc = 0.01,
                    Inc = 5.0,
                    Lan = 10.0,
                    ArgPe = 20.0,
                    MeanAnomalyAtEpoch = 1.2,
                    Epoch = 90.0,
                    Mu = 3.5316e12,
                    Encounter = new OrbitEncounter { TransitionType = TransitionType.Encounter, TransitionUt = 12345.0, BodyIndex = 2 },
                    Meta = new OrbitPayloadMeta { Source = meta.Source },
                },
            };

            yield return new object[]
            {
                new OrbitEncounter { TransitionType = TransitionType.Encounter, TransitionUt = 12345.0, BodyIndex = 2 },
            };

            yield return new object[]
            {
                new VesselOrbitTruth
                {
                    Position = new Vec3(1, 2, 3),
                    Velocity = new Vec3(4, 5, 6),
                    FrameRotating = true,
                    Meta = meta,
                },
            };

            yield return new object[]
            {
                new VesselFlight
                {
                    Latitude = -0.05,
                    Longitude = 179.9,
                    AltitudeAsl = 71000.0,
                    AltitudeTerrain = 70500.0,
                    VerticalSpeed = 12.5,
                    SurfaceSpeed = 2200.0,
                    OrbitalSpeed = 2300.0,
                    GForce = 1.1,
                    DynamicPressureKPa = 3.4,
                    Mach = 6.2,
                    AtmDensity = 0.02,
                    Meta = meta,
                },
            };

            yield return new object[] { new Vec3(1, 2, 3) };

            yield return new object[] { meta };

            // M1 Task 2 POCOs

            yield return new object[]
            {
                new VesselAttitude { Pitch = 12.5, Heading = 270.0, Roll = -3.0, Meta = meta },
            };

            yield return new object[]
            {
                new VesselResources
                {
                    Resources = new Dictionary<string, ResourceAmount>
                    {
                        ["ElectricCharge"] = new ResourceAmount { Current = 0, Max = 150 },
                    },
                    Meta = meta,
                },
            };

            yield return new object[] { new ResourceAmount { Current = 0, Max = 150 } };

            yield return new object[]
            {
                new VesselThermal
                {
                    MaxSkinTempRatio = 0.4,
                    MaxInternalTempRatio = 0.6,
                    HottestPart = new ThermalHottestPart { InternalTemp = 500, MaxTemp = 1200, SkinTemp = 800, SkinMaxTemp = 2400 },
                    Meta = meta,
                },
            };

            yield return new object[] { new ThermalHottestPart { InternalTemp = 500, MaxTemp = 1200, SkinTemp = 800, SkinMaxTemp = 2400 } };

            yield return new object[]
            {
                new VesselControl
                {
                    Sas = true,
                    SasMode = SasMode.Prograde,
                    Rcs = false,
                    Gear = true,
                    Brakes = false,
                    Lights = true,
                    Throttle = 0.5,
                    ActionGroups = new[]
                    {
                        new ActionGroupState { Index = 1, Name = "AG1", State = true },
                        new ActionGroupState { Index = 2, Name = "AG2", State = false },
                    },
                    Meta = meta,
                },
            };

            yield return new object[]
            {
                new VesselComms { Connected = true, SignalStrength = 0.85, ControlState = ControlState.Full, Meta = meta },
            };

            yield return new object[]
            {
                new VesselPropulsion { TotalMass = 12.5, DryMass = 8.0, CurrentThrust = 200.0, AvailableThrust = 250.0, Meta = meta },
            };

            yield return new object[]
            {
                new VesselManeuver
                {
                    Nodes = new List<ManeuverNode>
                    {
                        new ManeuverNode { Ut = 12345.0, DvRadial = 1.0, DvNormal = 2.0, DvPrograde = 300.0, DvTotal = 300.02 },
                    },
                    Meta = meta,
                },
            };

            yield return new object[] { new ManeuverNode { Ut = 12345.0, DvRadial = 1.0, DvNormal = 2.0, DvPrograde = 300.0, DvTotal = 300.02 } };

            yield return new object[]
            {
                new VesselTarget
                {
                    Name = "Munar Relay",
                    Kind = TargetKind.Vessel,
                    RelativePosition = new Vec3(10, 20, 30),
                    RelativeVelocity = new Vec3(1, 2, 3),
                    Orbit = null,
                    Meta = meta,
                },
            };

            yield return new object[]
            {
                new VesselCrew
                {
                    Count = 3,
                    Capacity = 4,
                    Crew = new List<CrewMember>
                    {
                        new CrewMember { Name = "Jebediah Kerman", Trait = "Pilot", ExperienceLevel = 5, Type = "Crew", RosterStatus = "Assigned" },
                    },
                    Meta = meta,
                },
            };

            yield return new object[] { new CrewMember { Name = "Bill Kerman", Trait = "Engineer", ExperienceLevel = 3, Type = "Crew", RosterStatus = "Assigned" } };

            yield return new object[]
            {
                new VesselStructure { CurrentStage = 2, PartCount = 42, Meta = meta },
            };

            yield return new object[]
            {
                new WarpState { WarpRate = 4.0, WarpRateIndex = 3, WarpMode = WarpMode.High, Paused = false, Meta = meta },
            };

            yield return new object[]
            {
                new DockAlignment
                {
                    RelativePosition = new Vec3(1, 2, 3),
                    RelativeVelocity = new Vec3(0.1, 0.2, 0.3),
                    Distance = 3.74,
                    ForwardDot = -0.98,
                    OwnPortState = DockingPortState.Docked,
                    TargetPortState = DockingPortState.Docked,
                    TargetVesselPersistentId = 4000000001u,
                    TargetPortPersistentId = 1234u,
                    Meta = meta,
                },
            };

            yield return new object[]
            {
                new VesselSurface { Biome = "Highlands", LandedAt = "KSC_LaunchPad", HeightFromTerrain = 1.25, Meta = meta },
            };
        }

        [Theory]
        [MemberData(nameof(PocoToWireFixtures))]
        public void ToWireIncludesAKeyForEveryPublicReadablePropertyOfThePoco(object pocoInstance)
        {
            var pocoType = pocoInstance.GetType();

            var toWireMethod = typeof(VesselViewProvider).GetMethod(
                "ToWire",
                System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static,
                binder: null,
                types: new[] { pocoType },
                modifiers: null);

            Assert.True(toWireMethod != null, $"VesselViewProvider has no private static ToWire({pocoType.Name}) overload -- either it was renamed/removed, or this test fixture needs updating.");

            var wire = toWireMethod!.Invoke(null, new[] { pocoInstance }) as IDictionary<string, object?>;
            Assert.NotNull(wire);

            var properties = pocoType.GetProperties(System.Reflection.BindingFlags.Public | System.Reflection.BindingFlags.Instance);
            Assert.NotEmpty(properties);

            foreach (var property in properties)
            {
                if (!property.CanRead)
                {
                    continue;
                }

                var wireKey = char.ToLowerInvariant(property.Name[0]) + property.Name.Substring(1);
                Assert.True(
                    wire!.ContainsKey(wireKey),
                    $"{pocoType.Name}.{property.Name} has no corresponding \"{wireKey}\" key in ToWire's output -- a POCO field was added without wiring it onto the wire.");
            }
        }

        /// <summary>
        /// The shape gate above only asks whether a key exists, so it passes a
        /// wire that carries pitch under "yaw". Each axis therefore gets a
        /// value of its own here, and the assertion is that it arrives under
        /// its own key: a transposed pair is a wrong readback in the operator's
        /// ControlDelayStream rather than an absent one, which is worse.
        /// </summary>
        [Fact]
        public void ToWireCarriesEachControlAxisUnderItsOwnKey()
        {
            var control = new VesselControl
            {
                Throttle = 0.5,
                Pitch = 0.11,
                Yaw = 0.22,
                Roll = 0.33,
                TranslationX = 0.44,
                TranslationY = 0.55,
                TranslationZ = 0.66,
            };

            var toWireMethod = typeof(VesselViewProvider).GetMethod(
                "ToWire",
                System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Static,
                binder: null,
                types: new[] { typeof(VesselControl) },
                modifiers: null);
            Assert.NotNull(toWireMethod);

            var wire = toWireMethod!.Invoke(null, new object[] { control }) as IDictionary<string, object?>;
            Assert.NotNull(wire);

            Assert.Equal(0.11, wire!["pitch"]);
            Assert.Equal(0.22, wire["yaw"]);
            Assert.Equal(0.33, wire["roll"]);
            Assert.Equal(0.44, wire["translationX"]);
            Assert.Equal(0.55, wire["translationY"]);
            Assert.Equal(0.66, wire["translationZ"]);
        }

        // ----------------------------------------------------------------
        // Fix C: payload meta is slim -- its source only, never a
        // fabricated duplicate of the ENVELOPE meta's real
        // seq/deliveredAt/vantage/validAt (those are stamped once, for
        // real, by Sitrep.Core.Courier.MakeMeta onto StreamData<T>.Meta).
        // ----------------------------------------------------------------

        [Fact]
        public void PayloadMetaWireShapeCarriesOnlySourceNeverEnvelopeDuplicateFields()
        {
            var snapshot = SnapshotWith(
                identity: new Dictionary<string, object?> { ["id"] = VesselGuid, ["name"] = "Kerbal X", ["vesselType"] = "Ship", ["situation"] = "ORBITING" });

            var wire = VesselViewProvider.BuildIdentityWire(snapshot);
            var wireDict = Assert.IsType<Dictionary<string, object?>>(wire);
            var metaDict = Assert.IsType<Dictionary<string, object?>>(wireDict["meta"]);

            Assert.True(metaDict.ContainsKey("source"));
            Assert.Equal("vessel:" + VesselGuid, metaDict["source"]);
            Assert.False(metaDict.ContainsKey("quality"));

            // Before Fix C these four were always present, fabricated as
            // 0/""/0/"" every time (dead duplicates of the real values the
            // envelope alone stamps).
            Assert.False(metaDict.ContainsKey("seq"), "payload meta must not fabricate a duplicate of the envelope's real seq");
            Assert.False(metaDict.ContainsKey("deliveredAt"), "payload meta must not fabricate a duplicate of the envelope's real deliveredAt");
            Assert.False(metaDict.ContainsKey("vantage"), "payload meta must not fabricate a duplicate of the envelope's real vantage");
            Assert.False(metaDict.ContainsKey("validAt"), "payload meta must not fabricate a duplicate of the envelope's real validAt");
        }

        [Fact]
        public void PayloadMetaHasNoValidAtAtUtZero()
        {
            // UT 0 is reachable: a recording whose host had no clock yet
            // stamps its start there, and ManualClock begins there. Before
            // Fix C a 0 UT leaked onto EVERY payload's own meta as a
            // fabricated "validAt":0; PayloadMeta doesn't carry the field at
            // all now, so there is nothing left for it to leak into. Uses
            // time.warp (BuildWarp), the one channel that legitimately emits
            // with snapshot.Ut == 0 and no active vessel.
            var snapshot = new KspSnapshot
            {
                Ut = 0.0,
                Values = new Dictionary<string, object?>
                {
                    ["time"] = new Dictionary<string, object?> { ["warpRate"] = 1.0, ["warpRateIndex"] = 0, ["warpMode"] = "HIGH", ["paused"] = false },
                },
            };

            var wire = VesselViewProvider.BuildWarpWire(snapshot);
            var wireDict = Assert.IsType<Dictionary<string, object?>>(wire);
            var metaDict = Assert.IsType<Dictionary<string, object?>>(wireDict["meta"]);

            Assert.False(metaDict.ContainsKey("validAt"));
            Assert.Equal("game", metaDict["source"]);
        }


        private static List<object?> KerbinAndMun() => new List<object?>
        {
            new Dictionary<string, object?> { ["name"] = "Kerbin", ["index"] = 1 },
            new Dictionary<string, object?> { ["name"] = "Mun", ["index"] = 2 },
        };

        private static KspSnapshot SnapshotWith(
            Dictionary<string, object?>? identity = null,
            Dictionary<string, object?>? flight = null,
            Dictionary<string, object?>? orbit = null,
            List<object?>? bodies = null,
            Dictionary<string, object?>? attitude = null,
            Dictionary<string, object?>? resources = null,
            Dictionary<string, object?>? thermal = null,
            Dictionary<string, object?>? control = null,
            Dictionary<string, object?>? physics = null,
            Dictionary<string, object?>? comms = null,
            Dictionary<string, object?>? propulsion = null,
            Dictionary<string, object?>? misc = null,
            Dictionary<string, object?>? target = null,
            List<object?>? maneuverNodes = null,
            bool maneuverNodesKeyPresent = false,
            string? maneuverPlanner = null,
            Dictionary<string, object?>? time = null,
            Dictionary<string, object?>? dock = null,
            Dictionary<string, object?>? surface = null,
            Dictionary<string, object?>? landing = null,
            Dictionary<string, object?>? crew = null)
        {
            var vessel = new Dictionary<string, object?>();
            if (identity != null)
            {
                vessel["identity"] = identity;
            }
            if (flight != null)
            {
                vessel["flight"] = flight;
            }
            if (orbit != null)
            {
                vessel["orbit"] = orbit;
            }
            if (attitude != null)
            {
                vessel["attitude"] = attitude;
            }
            if (resources != null)
            {
                vessel["resources"] = resources;
            }
            if (thermal != null)
            {
                vessel["thermal"] = thermal;
            }
            if (control != null)
            {
                vessel["control"] = control;
            }
            if (physics != null)
            {
                vessel["physics"] = physics;
            }
            if (comms != null)
            {
                vessel["comms"] = comms;
            }
            if (propulsion != null)
            {
                vessel["propulsion"] = propulsion;
            }
            if (misc != null)
            {
                vessel["misc"] = misc;
            }
            if (target != null)
            {
                vessel["target"] = target;
            }
            if (maneuverPlanner != null)
            {
                vessel["maneuverPlanner"] = maneuverPlanner;
            }
            if (maneuverNodes != null || maneuverNodesKeyPresent)
            {
                vessel["maneuverNodes"] = maneuverNodes;
            }
            if (dock != null)
            {
                vessel["dock"] = dock;
            }
            if (surface != null)
            {
                vessel["surface"] = surface;
            }
            if (landing != null)
            {
                vessel["landing"] = landing;
            }
            if (crew != null)
            {
                vessel["crew"] = crew;
            }

            var values = new Dictionary<string, object?> { ["vessel"] = vessel };
            if (bodies != null)
            {
                values["bodies"] = bodies;
            }
            if (time != null)
            {
                values["time"] = time;
            }

            return new KspSnapshot { Ut = 0.0, Values = values };
        }
    }
}
