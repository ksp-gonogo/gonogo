using System;
using System.Collections.Generic;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Unit tests for the pure landing maths (<see cref="LandingModel"/>): the
    /// source-side relevance gate and the atmosphere-aware terminal-velocity
    /// model. No KSP types: the KSP capture feeds these the live readings.
    /// </summary>
    public class LandingModelTests
    {
        // ── Measured height from terrain ────────────────────────────────────

        [Fact]
        public void ASplashdownThatDipsUnderTheSeaIsMeasuredFromItsSurfaceAndNotItsFloor()
        {
            // A capsule's splashdown as the game gave it: 0.19 m under, over water 1,024 m deep.
            Assert.Equal(-0.19, LandingModel.HeightAboveSurface(hasOcean: true, altitude: -0.19, radarAltitude: 1023.69));
        }

        [Theory]
        [InlineData(true, 0.39, 0.39)]
        [InlineData(true, 2400.0, 613.99)]
        [InlineData(false, -120.0, 35.0)]
        public void AHeightThatIsAlreadyAboveTheSurfaceIsLeftAlone(bool hasOcean, double altitude, double radarAltitude)
        {
            Assert.Equal(radarAltitude, LandingModel.HeightAboveSurface(hasOcean, altitude, radarAltitude));
        }

        [Fact]
        public void AnAirlessBodyDescentInsideTheTerrainEnvelopeCarriesItsMeasuredHeight()
        {
            // Over Mun highlands: 6100 m ASL, 2400 m above the ground, a periapsis
            // still above datum so KSP calls the situation ORBITING.
            Assert.Equal(2400.0, LandingModel.MeasuredHeightFromTerrain(
                loaded: true, packed: false, heightFromTerrain: 2400f, altitude: 6100));
        }

        [Fact]
        public void TheNoRaycastHitSentinelWithNoTerrainReadingIsAbsentNotAHeight()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, -1f, 40000));
        }

        [Fact]
        public void TheAslAltitudeKspSubstitutesForAMissedRayIsAbsent()
        {
            const double altitude = 5321.75;
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, (float)altitude, altitude));
        }

        [Fact]
        public void OverTheSeaTheHeightIsTheAltitudeAboveTheSeaSurface()
        {
            Assert.Equal(613.99, LandingModel.MeasuredHeightFromTerrain(
                true, false, 613.99f, 613.99, overSea: true));
            Assert.Equal(613.99, LandingModel.MeasuredHeightFromTerrain(
                true, false, -1f, 613.99, overSea: true));
        }

        [Fact]
        public void OverShallowSeaTheSurfaceIsStillTheWaterNotTheRayHitOnTheFloor()
        {
            Assert.Equal(40.0, LandingModel.MeasuredHeightFromTerrain(true, false, 52f, 40.0, overSea: true));
        }

        [Fact]
        public void OverLandAMissedRayWithNoTerrainReadingStaysAbsent()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, 613.99f, 613.99, overSea: false));
        }

        [Fact]
        public void OverLandAMissedRayFallsBackToTheAltitudeAboveKspsTerrain()
        {
            // 8 km ASL over highlands at 2.4 km: the ray read -1.
            Assert.Equal(5600.0, LandingModel.MeasuredHeightFromTerrain(true, false, -1f, 8000, terrainAltitude: 2400));
            // The ASL substitute for a miss is a miss too.
            Assert.Equal(5600.0, LandingModel.MeasuredHeightFromTerrain(true, false, 8000f, 8000, terrainAltitude: 2400));
        }

        [Fact]
        public void ARayThatHitIsPreferredToTheTerrainModel()
        {
            Assert.Equal(5590.0, LandingModel.MeasuredHeightFromTerrain(true, false, 5590f, 8000, terrainAltitude: 2400));
        }

        [Fact]
        public void TheTerrainFallbackIsAbsentWhenTheVesselIsBelowTheGroundItReads()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, -1f, 100, terrainAltitude: 250));
        }

        [Fact]
        public void TheTerrainFallbackKeepsTheLoadedAndPackedGates()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, true, -1f, 8000, terrainAltitude: 2400));
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(false, false, -1f, 8000, terrainAltitude: 2400));
        }

        [Fact]
        public void ASubmergedVesselOverTheSeaHasNoHeight()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, -1f, -2.0, overSea: true));
        }

        [Fact]
        public void APackedVesselOverTheSeaStaysAbsent()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, true, 100f, 100.0, overSea: true));
        }

        [Theory]
        [InlineData(true, -40.0, true)]
        [InlineData(true, 0.0, false)]
        [InlineData(true, 120.0, false)]
        [InlineData(false, -40.0, false)]
        public void OverTheSeaNeedsAnOceanAndGroundBelowSeaLevel(bool hasOcean, double terrain, bool expected)
        {
            Assert.Equal(expected, LandingModel.IsOverSea(hasOcean, terrain));
        }

        [Fact]
        public void APackedVesselsHeldValueIsAbsent()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(loaded: true, packed: true, heightFromTerrain: 812f, altitude: 30000));
        }

        [Fact]
        public void AnUnloadedVesselsHeldValueIsAbsent()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(loaded: false, packed: true, heightFromTerrain: 812f, altitude: 30000));
        }

        [Fact]
        public void ANonFiniteHeightIsAbsent()
        {
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, float.NaN, 1000));
            Assert.Null(LandingModel.MeasuredHeightFromTerrain(true, false, float.PositiveInfinity, 1000));
        }

        [Fact]
        public void AMeasuredZeroIsAHeightNotAbsence()
        {
            Assert.Equal(0.0, LandingModel.MeasuredHeightFromTerrain(true, false, 0f, 612.5));
        }

        [Fact]
        public void TheLowestPointSitsTheVesselsExtentBelowTheRootHeight()
        {
            // Root origin 40 m above the ground, landing legs reaching 3.5 m below it.
            Assert.Equal(36.5, LandingModel.LowestPointHeight(40.0, new[] { -1.2, -3.5, 0.8 }));
        }

        [Fact]
        public void GeometryEntirelyAboveTheRootRaisesTheLowestPoint()
        {
            Assert.Equal(41.0, LandingModel.LowestPointHeight(40.0, new[] { 1.0, 2.0 }));
        }

        [Fact]
        public void ALowestPointReachingUnderTheGroundIsOnTheGround()
        {
            Assert.Equal(0.0, LandingModel.LowestPointHeight(1.5, new[] { -1.7 }));
        }

        [Fact]
        public void NoGeometryIsNoLowestPoint()
        {
            Assert.Null(LandingModel.LowestPointHeight(40.0, System.Array.Empty<double>()));
        }

        [Fact]
        public void NonFiniteGeometryIsNoLowestPoint()
        {
            Assert.Null(LandingModel.LowestPointHeight(40.0, new[] { -1.0, double.NaN }));
        }

        [Fact]
        public void TheTouchdownLimitIsThatOfThePartThatMeetsTheGroundFirst()
        {
            // A Mk1 pod standing on its heat shield, under a parachute that would break at 12 m/s.
            Assert.Equal(9.0, LandingModel.TouchdownLimit(new[] { (-0.4, 14.0), (-0.9, 9.0), (0.8, 12.0) }));
        }

        [Fact]
        public void PartsThatMeetTheGroundTogetherAreHeldToTheWeakest()
        {
            Assert.Equal(7.0, LandingModel.TouchdownLimit(new[] { (-2.0, 12.0), (-1.98, 7.0), (-1.0, 4.0) }));
        }

        [Fact]
        public void NoGeometryIsNoTouchdownLimit()
        {
            Assert.Null(LandingModel.TouchdownLimit(System.Array.Empty<(double, double)>()));
            Assert.Null(LandingModel.TouchdownLimit(new[] { (double.NaN, 12.0), (-1.0, 9.0) }));
        }

        // ── Relevance gate ──────────────────────────────────────────────────

        [Fact]
        public void RelevantWhenDescendingTowardASolidPqsSurfaceWithinHorizon()
        {
            // 1000 m up, descending 50 m/s => 20 s to terrain, horizon 120 s.
            Assert.True(LandingModel.IsRelevant(
                hasSolidSurface: true, hasPqs: true,
                verticalSpeed: -50, heightFromTerrain: 1000, horizonSeconds: 120, landedOrSplashed: false));
        }

        [Fact]
        public void NotRelevantWithoutSolidSurfaceOrPqs()
        {
            Assert.False(LandingModel.IsRelevant(false, true, -50, 1000, 120, landedOrSplashed: false));
            Assert.False(LandingModel.IsRelevant(true, false, -50, 1000, 120, landedOrSplashed: false));
        }

        [Fact]
        public void NotRelevantWhenAscendingOrLevel()
        {
            Assert.False(LandingModel.IsRelevant(true, true, +50, 1000, 120, landedOrSplashed: false));
            Assert.False(LandingModel.IsRelevant(true, true, 0, 1000, 120, landedOrSplashed: false));
        }

        [Fact]
        public void NotRelevantWhenStillBeyondTheClosureHorizon()
        {
            // 100 km up, descending 1 m/s => 100000 s to terrain, past a 120 s horizon.
            Assert.False(LandingModel.IsRelevant(true, true, -1, 100000, 120, landedOrSplashed: false));
        }

        [Fact]
        public void NotRelevantForACraftThatIsDownEvenWhileItStillSettles()
        {
            // 0.5 m up and sinking 0.02 m/s => 25 s to terrain, well inside the horizon.
            Assert.False(LandingModel.IsRelevant(true, true, -0.02, 0.5, 180, landedOrSplashed: true));
        }

        // ── Terminal velocity ───────────────────────────────────────────────

        [Fact]
        public void TerminalVelocityUnchangedAtEqualDensityWhenAtTerminal()
        {
            // D == W (at terminal), same density => v_t == vNow.
            var vt = LandingModel.TerminalVelocityAt(
                dragForce: 10, weight: 10, vNow: 100, rhoNow: 0.1, rhoAt: 0.1);
            Assert.NotNull(vt);
            Assert.Equal(100.0, vt!.Value, 6);
        }

        [Fact]
        public void TerminalVelocityDropsInDenserAirTowardTheGround()
        {
            // Ground air 4x denser => terminal velocity halves.
            var vt = LandingModel.TerminalVelocityAt(
                dragForce: 10, weight: 10, vNow: 100, rhoNow: 0.1, rhoAt: 0.4);
            Assert.NotNull(vt);
            Assert.Equal(50.0, vt!.Value, 6);
        }

        [Fact]
        public void TerminalVelocityNullOnNonPositiveInputs()
        {
            Assert.Null(LandingModel.TerminalVelocityAt(0, 10, 100, 0.1, 0.1));
            Assert.Null(LandingModel.TerminalVelocityAt(10, 10, 100, 0, 0.1));
            Assert.Null(LandingModel.TerminalVelocityAt(10, 10, 100, 0.1, 0));
        }

        // ── Regime ──────────────────────────────────────────────────────────

        [Fact]
        public void ClassifyRegimeReadsTheDragWeightBalance()
        {
            Assert.Equal("at-terminal", LandingModel.ClassifyRegime(10.2, 10.0));
            Assert.Equal("decelerating", LandingModel.ClassifyRegime(20.0, 10.0));
            Assert.Equal("accelerating", LandingModel.ClassifyRegime(5.0, 10.0));
        }

        // ── Atmosphere-aware time to impact ─────────────────────────────────

        [Fact]
        public void AtmosphericTimeToImpactIntegratesTheDensityColumn()
        {
            // At terminal (D==W), constant density: dt = height / vNow.
            // 200 m at a constant 0.4 density; vNow 50, rhoNow 0.4 => v_t = 50
            // everywhere => TTI = 200 / 50 = 4 s.
            var tti = LandingModel.AtmosphericTimeToImpact(
                dragForce: 10, weight: 10, vNow: 50, rhoNow: 0.4,
                altitudes: new[] { 200.0, 100.0, 0.0 },
                densities: new[] { 0.4, 0.4, 0.4 });
            Assert.NotNull(tti);
            Assert.Equal(4.0, tti!.Value, 6);
        }

        [Fact]
        public void AtmosphericTimeToImpactNullOnDegenerateProfile()
        {
            Assert.Null(LandingModel.AtmosphericTimeToImpact(
                10, 10, 50, 0.4, new[] { 100.0 }, new[] { 0.4 }));
        }

        // ── The all-or-nothing field set ────────────────────────────────────

        [Fact]
        public void AtmosphericFieldsAreAbsentEntirelyWhenTheDragCouldNotBeRead()
        {
            // Null drag is "we could not read the parts", not "this craft has no
            // drag". Every field below is derived from those same parts, so they
            // are unknowable TOGETHER: publishing any of them from a zero yields
            // a plausible terminal velocity, a plausible time to impact, a
            // descent regime classified from a zero ratio and "no parachutes",
            // in the one place a reader is deciding whether a landing survives.
            Assert.Null(LandingModel.AtmosphericFields(
                dragForce: null, parachuteState: null,
                weight: 10, vNow: 50, rhoNow: 0.4, rhoGround: 0.4,
                altitudes: new[] { 200.0, 100.0, 0.0 },
                densities: new[] { 0.4, 0.4, 0.4 }));
        }

        [Fact]
        public void AtmosphericFieldsCarryTheWholeSetWhenTheDragWasRead()
        {
            // The sibling of the assertion above: all-or-nothing means the
            // present case has to be all, or "absent" would stop meaning
            // anything.
            var fields = LandingModel.AtmosphericFields(
                dragForce: 10, parachuteState: "armed",
                weight: 10, vNow: 50, rhoNow: 0.4, rhoGround: 0.4,
                altitudes: new[] { 200.0, 100.0, 0.0 },
                densities: new[] { 0.4, 0.4, 0.4 });

            Assert.NotNull(fields);
            Assert.Equal(50.0, (double)fields!["terminalVelocity"]!, 6);
            Assert.Equal(50.0, (double)fields["projectedTouchdownSpeed"]!, 6);
            Assert.Equal(4.0, (double)fields["atmosphericTimeToImpact"]!, 6);
            Assert.Equal("at-terminal", fields["descentRegime"]);
            Assert.Equal(1.0, (double)fields["dragToWeightRatio"]!, 6);
            Assert.Equal("armed", fields["parachuteState"]);
        }

        [Fact]
        public void AWeightlessCraftStillReportsItsRatioAsUnknownRatherThanZero()
        {
            var fields = LandingModel.AtmosphericFields(
                dragForce: 10, parachuteState: "none",
                weight: 0, vNow: 50, rhoNow: 0.4, rhoGround: 0.4,
                altitudes: new[] { 200.0, 100.0, 0.0 },
                densities: new[] { 0.4, 0.4, 0.4 });

            Assert.NotNull(fields);
            Assert.Null(fields!["dragToWeightRatio"]);
        }

        // ── A craft gliding on its wings ────────────────────────────────────

        private const double KerbinMu = 3.5316e12;

        private static double KerbinAir(double altitude) => 1.225 * Math.Exp(-altitude / 5600.0);

        private static double KerbinGravity(double altitude) => KerbinMu / Math.Pow(600_000.0 + altitude, 2);

        [Fact]
        public void AGlidingPlaneReachesTheGroundAtItsGlideSpeedAndItsOwnSinkRate()
        {
            // A 5 t plane in a steady glide at 1000 m: 80 m/s along its path, sinking 10 m/s. Flown step by step with
            // its lift square to the path, it reaches the ground after 109.8 s at 73 m/s.
            const double altitude = 1000.0;
            var weight = 5.0 * KerbinGravity(altitude);
            var altitudes = new double[9];
            var densities = new double[9];
            for (var i = 0; i <= 8; i++)
            {
                altitudes[i] = altitude * (8 - i) / 8.0;
                densities[i] = KerbinAir(altitudes[i]);
            }

            var fields = LandingModel.AtmosphericFields(
                dragForce: weight * 10.0 / 80.0, parachuteState: "none",
                weight: weight, vNow: 80, rhoNow: KerbinAir(altitude), rhoGround: KerbinAir(0),
                altitudes: altitudes, densities: densities,
                liftForce: weight * Math.Sqrt(1 - 1.0 / 64.0), verticalSpeed: -10);

            Assert.InRange((double)fields!["projectedTouchdownSpeed"]!, 72.0, 74.5);
            Assert.InRange((double)fields["atmosphericTimeToImpact"]!, 100.0, 112.0);
            Assert.Equal(80.0, (double)fields["terminalVelocity"]!, 6);
            Assert.Equal("at-terminal", fields["descentRegime"]);
        }

        [Fact]
        public void ACapsuleThatMakesSomeLiftIsStillReadAsFalling()
        {
            Dictionary<string, object?> With(double lift) => LandingModel.AtmosphericFields(
                dragForce: 10, parachuteState: "none",
                weight: 12, vNow: 50, rhoNow: 0.4, rhoGround: 0.5,
                altitudes: new[] { 200.0, 100.0, 0.0 },
                densities: new[] { 0.4, 0.45, 0.5 },
                liftForce: lift, verticalSpeed: -40)!;

            Assert.Equal(With(0), With(3));
        }
    }
}
