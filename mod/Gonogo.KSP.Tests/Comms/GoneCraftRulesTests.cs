using System;
using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP.CommandCentres;
using Gonogo.KSP.Tests.CurrencyDelay;
using Sitrep.Contract;
using Sitrep.Host.Comms;
using Xunit;

namespace Gonogo.KSP.Tests.Comms
{
    /// <summary>
    /// Which vessels are followed after they leave the game, and where each is
    /// placed from then on: one on the ground or coming down turns with its
    /// body, one in orbit goes on round it.
    /// </summary>
    [Collection(CommsCoreUplinkStatics.Name)]
    public class GoneCraftRulesTests
    {
        private const double Radius = 200_000.0;

        private static CelestialBody Mun()
        {
            var body = UnityStandIns.Alive<CelestialBody>();
            body.Radius = Radius;
            body.gravParameter = 6.5e10;
            // The position setter moves a scene transform, which there is none of here
            typeof(CelestialBody).GetField("_position", System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!
                .SetValue(body, new Vector3d(0.0, 0.0, 0.0));
            body.BodyFrame = Turned(0.0);
            return body;
        }

        private static Planetarium.CelestialFrame Turned(double radians) => new Planetarium.CelestialFrame
        {
            X = new Vector3d(Math.Cos(radians), Math.Sin(radians), 0.0),
            Y = new Vector3d(-Math.Sin(radians), Math.Cos(radians), 0.0),
            Z = new Vector3d(0.0, 0.0, 1.0),
        };

        private static Vessel Craft(CelestialBody body, VesselType type = VesselType.Probe, double sma = 300_000.0, bool landed = false, double altitude = 100_000.0)
        {
            var vessel = UnityStandIns.Craft(Guid.NewGuid(), type: type);
            var driver = UnityStandIns.Alive<OrbitDriver>();
            driver.orbit = new Orbit { semiMajorAxis = sma, eccentricity = 0.0, referenceBody = body };
            vessel.orbitDriver = driver;
            vessel.Landed = landed;
            vessel.altitude = altitude;
            return vessel;
        }

        private static List<string> Followed(params Vessel[] vessels) =>
            GonePlaces.RulesOf(vessels).Where(entry => entry.Value != null).Select(entry => entry.Key).ToList();

        [Theory]
        [InlineData(VesselType.Ship, true)]
        [InlineData(VesselType.Probe, true)]
        [InlineData(VesselType.Relay, true)]
        [InlineData(VesselType.Lander, true)]
        [InlineData(VesselType.Rover, true)]
        [InlineData(VesselType.Base, true)]
        [InlineData(VesselType.Station, true)]
        [InlineData(VesselType.Debris, false)]
        [InlineData(VesselType.Flag, false)]
        [InlineData(VesselType.SpaceObject, false)]
        [InlineData(VesselType.EVA, false)]
        [InlineData(VesselType.DeployedSciencePart, false)]
        [InlineData(VesselType.DroppedPart, false)]
        public void OnlyWhatACentreListsAfterItsEndIsFollowed(VesselType type, bool followed)
        {
            Assert.Equal(followed, Followed(Craft(Mun(), type)).Count == 1);
        }

        /// <summary>The game holds the wreck of the craft being flown until the scene changes, and it has gone.</summary>
        [Fact]
        public void AWreckTheGameStillListsIsNotPresent()
        {
            var wreck = Craft(Mun());
            wreck.state = Vessel.State.DEAD;

            Assert.Empty(GonePlaces.RulesOf(new[] { wreck }));
        }

        /// <summary>A craft that turns into debris is still in the game, so it is not missed.</summary>
        [Fact]
        public void AVesselThatIsNotFollowedStillCountsAsPresent()
        {
            var places = new GonePlaces();
            var craft = Craft(Mun());
            places.Note(GonePlaces.RulesOf(new[] { craft }), 10.0);

            craft.vesselType = VesselType.Debris;
            places.Note(GonePlaces.RulesOf(new[] { craft }), 11.0);

            Assert.Empty(places.At(11.0));
        }

        [Theory]
        [InlineData(true, 300_000.0, 0.0)]
        [InlineData(false, 120_000.0, 500.0)]
        public void AVesselLandedOrOnItsWayIntoTheGroundTurnsWithTheBody(bool landed, double sma, double altitude)
        {
            var body = Mun();
            var places = new GonePlaces();
            places.Note(GonePlaces.RulesOf(new[] { Craft(body, sma: sma, landed: landed, altitude: altitude) }), 10.0);
            places.Note(GonePlaces.RulesOf(Array.Empty<Vessel>()), 11.0);
            var before = Assert.Single(places.At(11.0)).At;

            body.BodyFrame = Turned(Math.PI / 2.0);
            var after = Assert.Single(places.At(500.0)).At;

            Assert.Equal(Radius + altitude, before.magnitude, 3);
            Assert.Equal(Radius + altitude, after.magnitude, 3);
            Assert.True((after - before).magnitude > Radius);
        }

        [Fact]
        public void AVesselInOrbitGoesOnRoundItsBody()
        {
            var zup = Planetarium.Zup;
            Planetarium.Zup = Turned(0.0);
            try
            {
                var places = new GonePlaces();
                places.Note(GonePlaces.RulesOf(new[] { Craft(Mun()) }), 10.0);
                places.Note(GonePlaces.RulesOf(Array.Empty<Vessel>()), 11.0);

                var before = Assert.Single(places.At(11.0)).At;
                var after = Assert.Single(places.At(511.0)).At;

                Assert.Equal(300_000.0, before.magnitude, 3);
                Assert.Equal(300_000.0, after.magnitude, 3);
                Assert.True((after - before).magnitude > 1_000.0);
            }
            finally
            {
                Planetarium.Zup = zup;
            }
        }

        /// <summary>
        /// The game removes an unloaded craft from an atmosphere with nobody
        /// flying it, and it really has gone: a ground station that had it
        /// behind the body sees the empty place once the body has turned it round.
        /// </summary>
        [Fact]
        public void AnUnattendedProbeLostInTheAirOutOfContactIsSeenGoneOnceItsPlaceComesIntoView()
        {
            var body = Mun();
            body.atmosphere = true;
            body.atmosphereDepth = 70_000.0;
            var probe = Craft(body, altitude: 30_000.0);
            probe.loaded = false;
            var centres = new[] { new KspCommandCentre("ground:KSC", "KSC", CommandCentreKind.GroundStation, bodyIndex: 1, node: null, position: new Vector3d(-10.0 * Radius, 0.0, 0.0), active: true) };
            var roster = new List<CommandCentreEntry> { new CommandCentreEntry { Id = "ground:KSC", IsHome = true } };
            var bodies = new[] { new SightBody(new Vector3d(0.0, 0.0, 0.0), Radius) };
            var places = new GonePlaces();
            places.Note(GonePlaces.RulesOf(new[] { probe }), 10.0);
            places.Note(GonePlaces.RulesOf(Array.Empty<Vessel>()), 11.0);
            IReadOnlyDictionary<string, double> Seeing(double ut) =>
                SightLines.Rows(places.At(ut), centres, roster, new SignalDelayConfig { Enabled = true, LightSpeedScale = 1.0 }, bodies)["vessel:" + probe.id];

            Assert.Empty(Seeing(11.0));

            body.BodyFrame = Turned(Math.PI);
            Assert.True(Seeing(500.0).ContainsKey("ground:KSC"));
        }

        /// <summary>A quickload or a revert puts the clock back and the craft with it.</summary>
        [Fact]
        public void ACraftTheReloadBringsBackIsNotShownAsGone()
        {
            var places = new GonePlaces();
            var craft = Craft(Mun(), landed: true);
            places.Note(GonePlaces.RulesOf(new[] { craft }), 100.0);
            places.Note(GonePlaces.RulesOf(Array.Empty<Vessel>()), 500.0);

            places.Note(GonePlaces.RulesOf(new[] { craft }), 100.0);

            Assert.Empty(places.At(100.0));
        }

        /// <summary>A craft launched after the quicksave is in neither the loaded game nor its past.</summary>
        [Fact]
        public void ACraftThatIsNotInAnEarlierTimelineIsNotTakenToHaveGone()
        {
            var places = new GonePlaces();
            places.Note(GonePlaces.RulesOf(new[] { Craft(Mun(), landed: true) }), 500.0);

            places.Note(GonePlaces.RulesOf(Array.Empty<Vessel>()), 100.0);

            Assert.Empty(places.At(100.0));
        }

        /// <summary>A load of another save can be later in time, so the clock alone does not show it.</summary>
        [Fact]
        public void ATimelineResetForgetsEveryPlace()
        {
            var look = CurrencyDelaySourceText.ReadRelative("ContactPlanUplink.cs");

            Assert.Contains("OnTimelineReset(() => _timelineReplaced = true);", look, StringComparison.Ordinal);
            Assert.Contains("_gonePlaces.Clear();", look, StringComparison.Ordinal);
        }

        /// <summary>A look needs a live scene, so this reads its source.</summary>
        [Fact]
        public void TheContactLookHandsOverSightOfTheGone()
        {
            var look = CurrencyDelaySourceText.ReadRelative("ContactPlanUplink.cs");

            Assert.Contains("GoneSight = sight != null ? GoneSightOf(", look, StringComparison.Ordinal);
            Assert.Contains("_gonePlaces.Note(GonePlaces.RulesOf(vessels), ut);", look, StringComparison.Ordinal);
            Assert.Contains("SightLines.Rows(_gonePlaces.At(ut),", look, StringComparison.Ordinal);
        }
    }
}
