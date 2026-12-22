using System;
using System.Collections.Generic;
using System.Linq;
using Gonogo.KSP;
using Sitrep.Host;
using Xunit;

namespace Gonogo.KSP.Tests
{
    /// <summary>
    /// A craft under RealChute canopies, read through stand-ins that carry the
    /// mod's own member names, at moments of four falls to Kerbin's ground flown
    /// from 15 km with RealChute's own drag and opening rules.
    /// </summary>
    public class RealChuteReadsTests
    {
        private sealed class MaterialDefinition
        {
            public float DragCoefficient { get; set; } = 1f;
        }

        private sealed class Parachute
        {
            public float preDeployedDiameter;
            public float deployedDiameter;
            public bool minIsPressure = true;
            public float minDeployment = 25000f;
            public float minPressure = 0.04f;
            public float deploymentAlt = 1000f;
            public float cutAlt = -1f;
            public float preDeploymentSpeed = 2f;
            public float deploymentSpeed = 6f;
            public double time;
            public string depState = "STOWED";
            public double currentArea;
            internal MaterialDefinition mat = new MaterialDefinition();
        }

        private sealed class RealChuteModule
        {
            public bool armed;
            public bool staged = true;
            public float timer;
            public bool mustGoDown;
            public List<Parachute> parachutes = new List<Parachute>();
        }

        private sealed class ModuleParachute
        {
            public string depState = "DEPLOYED";
        }

        private static class Renamed
        {
            internal sealed class RealChuteModule
            {
                public bool armed;
            }

            internal sealed class Parachute
            {
                public string depState = "DEPLOYED";
            }
        }

        private static double Area(double diameter) => Math.PI * diameter * diameter / 4.0;

        private static Parachute Canopy(double part, double full, string state, double time = 60.0, float cd = 1f, float opensAt = 1000f)
        {
            return new Parachute
            {
                preDeployedDiameter = (float)part,
                deployedDiameter = (float)full,
                depState = state,
                time = time,
                deploymentAlt = opensAt,
                currentArea = state == "PREDEPLOYED" ? Area(part) : state == "STOWED" || state == "CUT" ? 0.0 : Area(full),
                mat = new MaterialDefinition { DragCoefficient = cd },
            };
        }

        private static IReadOnlyList<AreaCanopy> Read(params Parachute[] canopies) =>
            RealChuteReads.Read(new RealChuteModule { parachutes = canopies.ToList() })!;

        /// <summary>One moment of a fall: metres above the ground, m/s, the craft's own drag in kN, tonnes, m/s², and the air's density from the craft down to the ground.</summary>
        private sealed record Moment(double Height, double Speed, double BodyDrag, double Mass, double Gravity, double[] Air)
        {
            public double[] Altitudes => Enumerable.Range(0, 9).Select(i => Height * (8 - i) / 8.0).ToArray();
        }

        private static readonly Moment SingleOpen = new Moment(324.579, 8.34368, 0.0269517, 1.34134, 9.79939,
            new[] { 1.11439, 1.11973, 1.12506, 1.13038, 1.13568, 1.14097, 1.14625, 1.15152, 1.15678 });

        private static readonly Moment SinglePartOpen = new Moment(4225.6, 201.269, 9.83361, 1.34134, 9.67327,
            new[] { 0.682159, 0.730997, 0.781584, 0.836648, 0.892717, 0.954868, 1.01715, 1.08741, 1.15678 });

        private static readonly Moment DrogueAndMainOpen = new Moment(507.391, 6.93081, 0.0463464, 5.64134, 9.79343,
            new[] { 1.09018, 1.09861, 1.10701, 1.11537, 1.12371, 1.13202, 1.1403, 1.14855, 1.15678 });

        private static readonly Moment DrogueOpenMainPartOpen = new Moment(1327.45, 50.3523, 2.20976, 5.64134, 9.76674,
            new[] { 0.985443, 1.00492, 1.02429, 1.04689, 1.06928, 1.09146, 1.11343, 1.1352, 1.15678 });

        private static readonly Moment ReefedOpen = new Moment(77.134, 7.1771, 0.020522, 2.14134, 9.80748,
            new[] { 1.14677, 1.14803, 1.14928, 1.15053, 1.15178, 1.15303, 1.15428, 1.15553, 1.15678 });

        private static readonly Moment SizedOpen = new Moment(217.711, 6.11376, 0.0146536, 3.14134, 9.80288,
            new[] { 1.12843, 1.13199, 1.13555, 1.1391, 1.14265, 1.14619, 1.14972, 1.15325, 1.15678 });

        private static (double Speed, double Seconds) OnTheDragNow(Moment at, IReadOnlyList<AreaCanopy> canopies)
        {
            var drag = LandingModel.DragWithCanopies(at.BodyDrag, canopies, at.Air[0], at.Speed);
            var fields = LandingModel.AtmosphericFields(
                drag, "deployed", at.Mass * at.Gravity, at.Speed, at.Air[0], at.Air[8], at.Altitudes, at.Air)!;
            return ((double)fields["projectedTouchdownSpeed"]!, (double)fields["atmosphericTimeToImpact"]!);
        }

        private static (double? Speed, double? Seconds) OnceOpen(Moment at, IReadOnlyList<AreaCanopy> canopies)
        {
            var drag = LandingModel.DragWithCanopies(at.BodyDrag, canopies, at.Air[0], at.Speed);
            var opening = new List<OpeningCanopy>();
            foreach (var canopy in canopies)
            {
                Assert.True(canopy.TryOpening(at.Mass, at.Height, _ => 0.9, out var one));
                if (one.HasValue)
                {
                    opening.Add(one.Value);
                }
            }
            var fields = LandingModel.FullDeployFields(
                drag, at.Mass, at.Gravity, at.Speed, at.Air[0], at.Altitudes, at.Air, opening);
            return ((double?)fields["fullDeployTouchdownSpeed"], (double?)fields["fullDeployTimeToImpact"]);
        }

        [Fact]
        public void AnOpenMainLandsTheCraftAtTheSpeedItIsFallingAt()
        {
            var shown = OnTheDragNow(SingleOpen, Read(Canopy(0.8, 20.7, "DEPLOYED")));

            Assert.Equal(8.19, shown.Speed, 1);
            Assert.InRange(shown.Seconds, 38.5, 40.0);
        }

        [Fact]
        public void ADrogueAndAMainBothCount()
        {
            var shown = OnTheDragNow(DrogueAndMainOpen, Read(
                Canopy(0.9, 6.3, "DEPLOYED", cd: 1.25f, opensAt: 2500f), Canopy(2.5, 51.2, "DEPLOYED")));

            Assert.Equal(6.73, shown.Speed, 1);
            Assert.InRange(shown.Seconds, 73.5, 75.0);
        }

        [Fact]
        public void AReefedMainAndOneSizedForTheCraftCount()
        {
            Assert.InRange(OnTheDragNow(ReefedOpen, Read(Canopy(1.25, 30.0, "DEPLOYED", opensAt: 700f))).Speed, 7.05, 7.25);
            Assert.InRange(OnTheDragNow(SizedOpen, Read(Canopy(2.2, 43.0, "DEPLOYED", opensAt: 700f))).Speed, 5.94, 6.14);
        }

        [Fact]
        public void AMainStillPartOpenLandsAtItsFullyOpenSpeed()
        {
            var shown = OnceOpen(SinglePartOpen, Read(Canopy(0.8, 20.7, "PREDEPLOYED")));

            Assert.InRange(shown.Speed!.Value, 8.1, 8.3);
            // Flown, this took 72.3 s: the fall to the opening height is taken at terminal speed, and the craft is still slowing to it here.
            Assert.InRange(shown.Seconds!.Value, 69.0, 79.5);
        }

        [Fact]
        public void AMainPartOpenUnderAnOpenDrogueLandsAtItsFullyOpenSpeed()
        {
            var shown = OnceOpen(DrogueOpenMainPartOpen, Read(
                Canopy(0.9, 6.3, "DEPLOYED", cd: 1.25f, opensAt: 2500f), Canopy(2.5, 51.2, "PREDEPLOYED")));

            Assert.InRange(shown.Speed!.Value, 6.6, 6.9);
            Assert.InRange(shown.Seconds!.Value, 121.0, 130.0);
        }

        [Fact]
        public void AStagedCanopyStillPackedIsCountedAsWaitingToOpen()
        {
            var packed = Read(Canopy(0.8, 20.7, "STOWED"));

            Assert.Equal("armed", packed.Single().Reading().Deployment);
            Assert.Equal(1000.0, packed.Single().Reading().FullDeployAltitude);
            Assert.InRange(OnceOpen(SinglePartOpen, packed).Speed!.Value, 8.1, 8.3);
        }

        [Fact]
        public void ACanopyOpeningStraightToFullIsReadAsOpeningAndLandsAtItsFullyOpenSpeed()
        {
            // Two seconds into an eight second opening, RealChute's own area then.
            var share = Math.Exp(2.0 - 8.0) * 2.0 / 8.0;
            var low = Canopy(0.8, 20.7, "LOWDEPLOYED", time: 2.0);
            low.currentArea = Area(20.7) * share;
            var at = SinglePartOpen with { Height = 900.0, Speed = 160.0, Air = SizedOpen.Air };

            var shown = OnceOpen(at, Read(low));

            Assert.Equal("semi-deployed", Read(low).Single().Reading().Deployment);
            Assert.InRange(shown.Speed!.Value, 8.0, 8.4);
        }

        [Fact]
        public void ACanopySetToCutAboveTheGroundNoLongerHoldsTheCraftBelowThatHeight()
        {
            var drogue = Canopy(0.9, 6.3, "DEPLOYED", cd: 1.25f, opensAt: 2500f);
            drogue.cutAlt = 700f;

            var shown = OnceOpen(DrogueOpenMainPartOpen, Read(drogue));

            Assert.InRange(shown.Speed!.Value, 90.0, 235.0);
        }

        [Fact]
        public void AirTooThinForACanopyLeavesItPacked()
        {
            Assert.True(Read(Canopy(0.8, 20.7, "STOWED")).Single().TryOpening(1.3, 5000.0, _ => 0.006, out var opening));

            Assert.False(opening.HasValue);
        }

        [Fact]
        public void ACanopyOpensFullyWhereTheAirIsThickEnoughWhenThatIsLower()
        {
            Assert.True(Read(Canopy(0.8, 20.7, "STOWED")).Single()
                .TryOpening(1.3, 5000.0, height => 0.05 - height / 50000.0, out var opening));

            Assert.InRange(opening!.Value.Reading.DeployAltitudeM, 499.0, 501.0);
        }

        [Theory]
        [InlineData("STOWED", false, false, "stowed")]
        [InlineData("STOWED", true, true, "armed")]
        [InlineData("PREDEPLOYED", false, true, "semi-deployed")]
        [InlineData("DEPLOYED", false, true, "deployed")]
        [InlineData("CUT", false, true, "cut")]
        public void EachStateIsReadInTheGamesOwnWords(string state, bool armed, bool staged, string expected)
        {
            var canopies = RealChuteReads.Read(new RealChuteModule
            {
                armed = armed,
                staged = staged,
                parachutes = { Canopy(0.8, 20.7, state) },
            })!;

            Assert.Equal(expected, canopies.Single().Reading().Deployment);
        }

        [Fact]
        public void APackedOrCutCanopyGivesNoDragWhateverAreaItLastHad()
        {
            var cut = Canopy(0.8, 20.7, "CUT");
            cut.currentArea = 300.0;

            Assert.Equal(0.0, Read(cut).Single().ForceKn(1.0, 100.0));
        }

        [Fact]
        public void AModuleOfAnotherKindIsNotOne()
        {
            Assert.Null(RealChuteReads.Read(new ModuleParachute()));
            Assert.Null(RealChuteReads.Read(null));
        }

        [Fact]
        public void AModuleThatCannotBeReadLeavesTheDragUnknownRatherThanZero()
        {
            var failures = new List<string>();

            var canopies = RealChuteReads.Read(new Renamed.RealChuteModule(), failures.Add)!;

            Assert.Null(LandingModel.DragWithCanopies(5.0, canopies, 1.0, 100.0));
            Assert.Equal(ParachuteSummary.Unknown, canopies.Single().Reading().Deployment);
            Assert.False(canopies.Single().TryOpening(1.3, 5000.0, _ => 1.0, out _));
            Assert.NotEmpty(failures);
        }

        private static Dictionary<string, object?> Design(RealChuteModule module) =>
            Assert.IsType<Dictionary<string, object?>>(Assert.Single(RealChuteReads.Design(module)!));

        [Fact]
        public void ACanopyInTheEditorIsReadFromHowItIsSetUp()
        {
            var canopy = Design(new RealChuteModule
            {
                timer = 3f,
                mustGoDown = true,
                parachutes = { Canopy(0.8, 20.7, "STOWED", cd: 1.25f) },
            });

            Assert.Equal(1.25, canopy["dragCoefficient"]);
            Assert.Equal(Area(0.8), (double)canopy["partOpenArea"]!, 4);
            Assert.Equal(Area(20.7), (double)canopy["openArea"]!, 3);
            Assert.Equal(2.0, canopy["partOpenSeconds"]);
            Assert.Equal(6.0, canopy["openSeconds"]);
            Assert.Equal(0.04, (double)canopy["minAirPressureToOpen"]!, 6);
            Assert.Null(canopy["opensBelow"]);
            Assert.Equal(1000.0, canopy["deployAltitude"]);
            Assert.Null(canopy["cutAltitude"]);
            Assert.Equal(3.0, canopy["delaySeconds"]);
            Assert.Equal(true, canopy["descendingOnly"]);
        }

        [Fact]
        public void ACanopyThatOpensByHeightCarriesThatHeightAndNoPressure()
        {
            var chute = Canopy(0.8, 20.7, "STOWED");
            chute.minIsPressure = false;
            chute.cutAlt = 200f;
            var canopy = Design(new RealChuteModule { parachutes = { chute } });

            Assert.Null(canopy["minAirPressureToOpen"]);
            Assert.Equal(25000.0, canopy["opensBelow"]);
            Assert.Equal(200.0, canopy["cutAltitude"]);
        }

        [Fact]
        public void ACanopyThatCannotBeReadIsListedWithNoFigures()
        {
            var missing = new List<string>();
            var unread = Assert.Single(RealChuteReads.Design(new Renamed.RealChuteModule(), missing.Add)!);
            var empty = Assert.Single(RealChuteReads.Design(new RealChuteModule())!);

            Assert.All(Assert.IsType<Dictionary<string, object?>>(unread).Values, Assert.Null);
            Assert.All(Assert.IsType<Dictionary<string, object?>>(empty).Values, Assert.Null);
            Assert.NotEmpty(missing);
        }

        [Fact]
        public void AModuleOfAnotherKindHasNoDesign()
        {
            Assert.Null(RealChuteReads.Design(new ModuleParachute()));
            Assert.Null(RealChuteReads.Design(null));
        }

        [Fact]
        public void ACraftWithNoSuchCanopyKeepsTheDragItHad()
        {
            Assert.Equal(12.345, LandingModel.DragWithCanopies(12.345, new List<AreaCanopy>(), 1.0, 100.0));
            Assert.Null(LandingModel.DragWithCanopies(null, new List<AreaCanopy>(), 1.0, 100.0));
        }
    }
}
