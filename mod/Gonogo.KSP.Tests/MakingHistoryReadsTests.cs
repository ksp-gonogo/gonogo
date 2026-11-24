using System.Collections.Generic;
using Gonogo.KSP;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// Which loaded Making History mission the capture reports
    /// (<see cref="MakingHistoryReads.PickMission"/>). The walk that reads the
    /// mission needs a live game and was never run in one, so the one decision
    /// that does not is checked here.
    /// </summary>
    public class MakingHistoryReadsTests
    {
        private static IReadOnlyList<(bool Started, bool Ended)> Missions(params (bool, bool)[] m) => m;

        [Fact]
        public void NoMissionsPicksNothing()
        {
            Assert.Equal(-1, MakingHistoryReads.PickMission(Missions()));
        }

        [Fact]
        public void ARunningMissionWinsOverAFinishedOneBeforeIt()
        {
            Assert.Equal(1, MakingHistoryReads.PickMission(Missions((true, true), (true, false))));
        }

        [Fact]
        public void AFinishedMissionIsKeptSoTheOutcomeStaysVisible()
        {
            Assert.Equal(1, MakingHistoryReads.PickMission(Missions((false, false), (true, true))));
        }

        [Fact]
        public void AMissionNotYetStartedIsStillReported()
        {
            Assert.Equal(0, MakingHistoryReads.PickMission(Missions((false, false))));
        }

        private static System.Func<string, object?> Reads(params (string, object?)[] values)
        {
            var map = new Dictionary<string, object?>();
            foreach (var (name, value) in values)
            {
                map[name] = value;
            }

            return name => map.TryGetValue(name, out var v) ? v : null;
        }

        [Fact]
        public void AnAltitudeTestCarriesItsAltitudeOperatorAndRadarFlag()
        {
            var test = MakingHistoryReads.TestFields(1, "TestVesselAltitude", Reads(("altitude", 5000.0), ("comparisonOperator", "GreaterThan"), ("useRadarAltimiter", false)))!;

            Assert.Equal("TestVesselAltitude", test["kind"]);
            Assert.Equal(5000.0, test["altitude"]);
            Assert.Equal("greater", test["operator"]);
            Assert.Equal(false, test["radar"]);
        }

        [Fact]
        public void ALessThanComparisonIsLess()
        {
            var test = MakingHistoryReads.TestFields(1, "TestVesselAltitude", Reads(("altitude", 100.0), ("comparisonOperator", "LessThan")))!;

            Assert.Equal("less", test["operator"]);
        }

        [Fact]
        public void ALandedTestCarriesTheSituationBodyAndSpeed()
        {
            var test = MakingHistoryReads.TestFields(1, "TestVesselSituationLanded", Reads(("situation", "LANDED"), ("locationBody", "Mun"), ("ignoreSurfaceVelocity", false), ("surfaceVelocity", 0.1)))!;

            Assert.Equal("LANDED", test["situation"]);
            Assert.Equal("Mun", test["body"]);
            Assert.Equal(false, test["ignoreSurfaceVelocity"]);
            Assert.Equal(0.1, test["surfaceVelocity"]);
        }

        [Fact]
        public void ALandedTestWithNoNamedBodyHasNoBodyAndNoSpeedNotZero()
        {
            var test = MakingHistoryReads.TestFields(1, "TestVesselSituationLanded", Reads(("situation", "LANDED")))!;

            Assert.Null(test["body"]);
            Assert.Null(test["surfaceVelocity"]);
        }

        [Fact]
        public void AnOrbitTestCarriesItsBody()
        {
            var test = MakingHistoryReads.TestFields(1, "TestOrbit", Reads(("orbitBody", "Kerbin")))!;

            Assert.Equal("Kerbin", test["body"]);
        }

        [Fact]
        public void AKindWithNoReaderIsStillNamed()
        {
            var test = MakingHistoryReads.TestFields(1, "TestFlyThrough", Reads())!;

            Assert.Equal("TestFlyThrough", test["kind"]);
            Assert.Single(test);
        }

        [Fact]
        public void ANodeWithSeveralTestModulesCarriesNoTest()
        {
            Assert.Null(MakingHistoryReads.TestFields(2, "TestVesselAltitude", Reads(("altitude", 5000.0))));
            Assert.Null(MakingHistoryReads.TestFields(0, null, Reads()));
        }
    }
}
