using System;
using System.Collections.Generic;
using Sitrep.Contract;
using Sitrep.Contract.TestSupport;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The descent figures of a craft flown by a model that has replaced the
    /// game's aerodynamics. The game's own per-part figure is then zero, or the dynamic
    /// pressure once per part, and neither is a drag.
    /// </summary>
    public class CraftAirForcesTests
    {
        private const double Gravity = 9.81;
        private const double Density = 1.155;
        private const double PodMass = 0.90;

        private static double Area(double diameter) => Math.PI * diameter * diameter / 4.0;

        private static double PressureKpa(double speed) => 0.5 * Density * speed * speed / 1000.0;

        /// <summary>A canopy as the replacement for the stock parachute keeps it: 1 m as a streamer, 25 m open.</summary>
        private static CraftCanopy Canopy(CraftCanopyStage stage, double secondsIntoStage = 0.0, double areaNow = 0.0) => new CraftCanopy
        {
            Stage = stage,
            Armed = true,
            DragCoefficient = 1.0,
            PartOpenArea = Area(1.0),
            FullyOpenArea = Area(25.0),
            AreaNow = areaNow,
            PartOpenSeconds = 2.0,
            FullyOpenSeconds = 6.0,
            SecondsIntoStage = secondsIntoStage,
            FullyOpensBelow = 700.0,
            OpensAtPressure = 0.01,
        };

        private sealed class Model : IAerodynamicsModel, IMeasuredAirForces
        {
            public string ProviderId => "planted";
            public double? Drag { get; set; }
            public double? Lift { get; set; } = 0.0;
            public IReadOnlyList<CraftCanopy>? Listed { get; set; } = Array.Empty<CraftCanopy>();
            public double? DragForceKn(object? vessel) => Drag;
            public double? LiftForceKn(object? vessel) => Lift;
            public IReadOnlyList<CraftCanopy>? Canopies(object? vessel) => Listed;
        }

        private sealed class NamesItselfOnly : IAerodynamicsModel
        {
            public string ProviderId => "stock";
        }

        private static Kernel Elected(IAerodynamicsModel model)
        {
            var kernel = new Kernel();
            kernel.RegisterCapability(new CapabilityDescriptor
            {
                Id = AerodynamicsCapability.Id,
                Exclusive = true,
                SpineCritical = false,
                Vanilla = _ => model,
            });
            kernel.Resolve(new ResolveOptions { KernelVersion = "1.0.0" });
            return kernel;
        }

        [Fact]
        public void TheElectedModelIsAskedOnlyWhereItMeasures()
        {
            var model = new Model { Drag = 1.0 };

            Assert.Same(model, CraftAirForces.Measuring(Elected(model)));
            Assert.Null(CraftAirForces.Measuring(Elected(new NamesItselfOnly())));
            Assert.Null(CraftAirForces.Measuring(new Kernel()));
        }

        [Fact]
        public void TheConformanceSuiteHoldsAModelThatMeasures()
        {
            Assert.ThrowsAny<Exception>(() => MeasuredAirForcesConformance.AssertMeasuredAirForcesContract(new Model { Drag = double.NaN }, new object()));
        }

        /// <summary>The landing fields, folded the way the capture folds them.</summary>
        private static Dictionary<string, object?> Landing(double gameDrag, bool applies, Model? model, double mass, double speed, double height = 300.0, double verticalSpeed = 0.0)
        {
            var read = CraftAirForces.Read(gameDrag, 0.0, applies, model, new object());
            var fields = ParachuteSummary.Fields(read.Readings());
            var alts = new[] { height, height / 2.0, 0.0 };
            var rhos = new[] { Density, Density, Density };
            var drag = read.WholeDragKn(Array.Empty<AreaCanopy>(), Density, speed);
            var atmospheric = LandingModel.AtmosphericFields(
                drag, ParachuteSummary.State(read.Readings()), mass * Gravity, speed, Density, Density, alts, rhos,
                read.LiftKn ?? 0.0, verticalSpeed);
            foreach (var field in atmospheric ?? new Dictionary<string, object?>())
            {
                fields[field.Key] = field.Value;
            }
            return fields;
        }

        [Theory]
        [InlineData(0)]
        [InlineData(2)]
        public void APodUnderAnOpenCanopyLandsAtTheSpeedItsCanopyGives(int partsHoldingPressure)
        {
            const double speed = 5.6;
            var model = new Model { Drag = 0.6 * PressureKpa(speed), Listed = new[] { Canopy(CraftCanopyStage.Open, 60.0, Area(25.0)) } };

            var landing = Landing(partsHoldingPressure * PressureKpa(speed), false, model, PodMass, speed);

            Assert.InRange(Assert.IsType<double>(landing["projectedTouchdownSpeed"]), 5.5, 5.65);
            Assert.Equal("deployed", landing["parachuteDeployment"]);
            Assert.Equal("deployed", landing["parachuteState"]);
        }

        [Theory]
        [InlineData(0)]
        [InlineData(19)]
        public void AStageWithNoParachuteLandsAtTheSpeedItsMeasuredDragGives(int partsHoldingPressure)
        {
            const double mass = 5.0;
            const double speed = 359.0;
            var model = new Model { Drag = mass * Gravity };

            var landing = Landing(partsHoldingPressure * PressureKpa(speed), false, model, mass, speed);

            Assert.Equal(speed, Assert.IsType<double>(landing["projectedTouchdownSpeed"]), 3);
            Assert.Equal("none", landing["parachuteDeployment"]);
        }

        [Fact]
        public void AGlidingPlaneIsHeldUpByTheLiftTheModelMeasures()
        {
            const double mass = 5.0;
            const double speed = 100.0;
            var weight = mass * Gravity;
            var path = Math.Atan(0.1);
            var model = new Model { Drag = weight * Math.Sin(path), Lift = weight * Math.Cos(path) };

            var landing = Landing(0.0, false, model, mass, speed, 300.0, -speed * Math.Sin(path));

            Assert.Equal(speed, Assert.IsType<double>(landing["projectedTouchdownSpeed"]), 3);
            Assert.Equal(300.0 / (speed * Math.Sin(path)), Assert.IsType<double>(landing["atmosphericTimeToImpact"]), 3);
        }

        [Theory]
        [InlineData(null)]
        [InlineData(double.NaN)]
        public void ALiftThatIsNotKnownLeavesTheDescentUnknown(double? lift)
        {
            var landing = Landing(0.0, false, new Model { Drag = 5.0, Lift = lift }, PodMass, 100.0);

            Assert.False(landing.ContainsKey("projectedTouchdownSpeed"));
        }

        [Fact]
        public void WithTheGamesDragOffAndNoModelToAskNothingIsKnownAndNothingReadsAsNone()
        {
            var landing = Landing(3.0, false, null, PodMass, 100.0);

            Assert.False(landing.ContainsKey("projectedTouchdownSpeed"));
            Assert.Null(landing["parachuteDeployment"]);
        }

        [Fact]
        public void AModelThatCouldNotReadTheCraftLeavesItUnknown()
        {
            var landing = Landing(3.0, false, new Model { Drag = null, Listed = null }, PodMass, 100.0);

            Assert.False(landing.ContainsKey("projectedTouchdownSpeed"));
            Assert.Null(landing["parachuteDeployment"]);
        }

        [Theory]
        [InlineData(double.NaN)]
        [InlineData(double.PositiveInfinity)]
        public void ADragThatIsNotANumberIsNotKnown(double drag)
        {
            Assert.Null(CraftAirForces.Read(3.0, 0.0, false, new Model { Drag = drag }, new object()).DragKn);
        }

        [Fact]
        public void TheGamesOwnDragStandsWhileItActsAndNoModelMeasuresAnother()
        {
            var read = CraftAirForces.Read(3.25, 1.5, true, null, new object());

            Assert.Equal(3.25, read.DragKn);
            Assert.Equal(1.5, read.LiftKn);
            Assert.Empty(read.Canopies!);
        }

        [Fact]
        public void ACanopyThatCouldNotBeReadIsNeitherStowedNorMissing()
        {
            var landing = Landing(0.0, false, new Model { Drag = 1.0, Listed = new[] { new CraftCanopy() } }, PodMass, 50.0);

            Assert.Null(landing["parachuteDeployment"]);
            Assert.False(landing.ContainsKey("projectedTouchdownSpeed"));
        }

        /* Above the height a canopy opens fully at, the fall is flown at the terminal speed of the drag measured now,
           so a streamer still to open there is left out and the time comes out up to a tenth short. The speed at the
           ground is not affected. */
        [Theory]
        [InlineData(CraftCanopyStage.Stowed, 0.0, 2000.0, 150.0)]
        [InlineData(CraftCanopyStage.Stowed, 0.0, 500.0, 120.0)]
        [InlineData(CraftCanopyStage.PartOpen, 1.0, 1500.0, 120.0)]
        [InlineData(CraftCanopyStage.Open, 2.0, 600.0, 90.0)]
        public void ACanopyStillToOpenGivesTheSpeedAndTimeAStepByStepFallDoes(CraftCanopyStage stage, double into, double height, double speed)
        {
            const double bodyArea = 0.6;
            var canopy = Canopy(stage, into, AreaAt(stage, into));
            var model = new Model { Drag = bodyArea * PressureKpa(speed), Listed = new[] { canopy } };
            var read = CraftAirForces.Read(0.0, 0.0, false, model, new object());
            var drag = read.WholeDragKn(Array.Empty<AreaCanopy>(), Density, speed);
            var opening = new List<OpeningCanopy>();
            foreach (var area in read.Canopies!)
            {
                Assert.True(area.TryOpening(PodMass, height, _ => 1.0, out var one));
                opening.Add(Assert.NotNull(one));
            }

            var fields = LandingModel.FullDeployFields(
                drag, PodMass, Gravity, speed, Density, new[] { height, 0.0 }, new[] { Density, Density }, opening);

            var (touchdown, seconds) = Fall(stage, into, height, speed, bodyArea);
            Assert.InRange(Assert.IsType<double>(fields["fullDeployTouchdownSpeed"]), touchdown * 0.98, touchdown * 1.02);
            Assert.InRange(Assert.IsType<double>(fields["fullDeployTimeToImpact"]), height > 700.0 ? seconds * 0.9 : seconds - 5.0, seconds + 5.0);
        }

        [Fact]
        public void ACraftOnWheelsUnderAMeasuredCanopyIsJudgedByTheSpeedTheCanopyLandsItAt()
        {
            const double speed = 120.0;
            const double height = 500.0;
            var model = new Model { Drag = 0.6 * PressureKpa(speed), Listed = new[] { Canopy(CraftCanopyStage.Stowed) } };
            var read = CraftAirForces.Read(0.0, 0.0, false, model, new object());
            var opening = new List<OpeningCanopy>();
            foreach (var area in read.Canopies!)
            {
                Assert.True(area.TryOpening(PodMass, height, _ => 1.0, out var one));
                opening.Add(Assert.NotNull(one));
            }

            var fields = LandingModel.FullDeployFields(
                read.WholeDragKn(Array.Empty<AreaCanopy>(), Density, speed), PodMass, Gravity, speed, Density,
                new[] { height, 0.0 }, new[] { Density, Density }, opening);

            var sink = Assert.IsType<double>(fields["touchdownSinkSpeed"]);
            Assert.Equal(fields["fullDeployTouchdownSpeed"], sink);
            var onWheels = new (double, bool, double?)[] { (-1.5, true, null), (-0.4, false, 15.0) };
            Assert.True(sink < LandingModel.TouchdownSinkLimit(onWheels));
        }

        private static double AreaAt(CraftCanopyStage stage, double into)
        {
            switch (stage)
            {
                case CraftCanopyStage.PartOpen:
                    return Area(Math.Min(1.0, into / 2.0));
                case CraftCanopyStage.Open:
                    return Area(1.0 + 24.0 * Math.Min(1.0, into / 6.0));
                default:
                    return 0.0;
            }
        }

        /// <summary>The fall stepped a millisecond at a time by the canopy's own rules: a streamer at once in enough air, fully open below its height once the streamer has finished.</summary>
        private static (double speed, double seconds) Fall(CraftCanopyStage stage, double into, double height, double speed, double bodyArea)
        {
            const double step = 0.001;
            double seconds = 0.0;
            if (stage == CraftCanopyStage.Stowed)
            {
                stage = CraftCanopyStage.PartOpen;
            }
            while (height > 0.0)
            {
                if (stage == CraftCanopyStage.PartOpen && height <= 700.0 && into >= 2.0)
                {
                    stage = CraftCanopyStage.Open;
                    into = 0.0;
                }
                double force = PressureKpa(speed) * (bodyArea + AreaAt(stage, into));
                speed += (Gravity - force / PodMass) * step;
                height -= speed * step;
                into += step;
                seconds += step;
            }
            return (speed, seconds);
        }
    }
}
