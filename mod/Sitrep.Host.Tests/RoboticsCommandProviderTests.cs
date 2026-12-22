using Sitrep.Contract;
using Sitrep.Host;
using Xunit;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// Unit tests for <see cref="RoboticsCommandProvider"/>'s <c>Handle*</c>
    /// glue against a <see cref="FakeRoboticsActuator"/>: proves typed args
    /// reach the correct actuator method with the correct values (never
    /// scrambled), that args-level validation (empty partId, contract-known
    /// scalar ranges) happens before the actuator is ever called, and that the
    /// actuator's live failure codes (<c>ModeUnavailable</c>/<c>NotFound</c>)
    /// surface unchanged through the provider. The field-write-vs-callback
    /// correctness is a KSP-side concern and is Deck-validated separately (no
    /// headless test can catch it).
    /// </summary>
    public class RoboticsCommandProviderTests
    {

        [Fact]
        public void HandleServoSetAnglePassesPartIdAndDegreesThrough()
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleServoSetAngle(actuator, new ServoSetAngleArgs { PartId = "42", Degrees = 73.5 });

            Assert.Equal("42", actuator.LastSetServoAnglePartId);
            Assert.Equal(73.5, actuator.LastSetServoAngleDegrees);
            Assert.Null(actuator.LastSetServoExtensionPartId);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleServoSetExtensionPassesPartIdAndMetresThrough()
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleServoSetExtension(actuator, new ServoSetExtensionArgs { PartId = "43", Metres = 1.25 });

            Assert.Equal("43", actuator.LastSetServoExtensionPartId);
            Assert.Equal(1.25, actuator.LastSetServoExtensionMetres);
            Assert.Null(actuator.LastSetServoAnglePartId);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleServoSetAngleAndExtensionRejectAnEmptyPartIdBeforeEverCallingTheActuator()
        {
            var actuator = new FakeRoboticsActuator();

            var angle = RoboticsCommandProvider.HandleServoSetAngle(actuator, new ServoSetAngleArgs { PartId = "", Degrees = 10.0 });
            var extension = RoboticsCommandProvider.HandleServoSetExtension(actuator, new ServoSetExtensionArgs { PartId = "", Metres = 1.0 });

            Assert.Equal(CommandErrorCode.NotFound, angle.ErrorCode);
            Assert.Equal(CommandErrorCode.NotFound, extension.ErrorCode);
            Assert.Null(actuator.LastSetServoAnglePartId);
            Assert.Null(actuator.LastSetServoExtensionPartId);
        }

        [Fact]
        public void HandleServoSetAngleSurfacesTheActuatorsCapabilityMismatchError()
        {
            var actuator = new FakeRoboticsActuator { SetServoAngleResult = CommandResult.Fail(CommandErrorCode.CapabilityMismatch) };

            var result = RoboticsCommandProvider.HandleServoSetAngle(actuator, new ServoSetAngleArgs { PartId = "7", Degrees = 1.0 });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.CapabilityMismatch, result.ErrorCode);
        }

        [Fact]
        public void HandleServoSetMotorPassesEnabledThroughAsAbsoluteState()
        {
            var actuator = new FakeRoboticsActuator();

            RoboticsCommandProvider.HandleServoSetMotor(actuator, new ServoSetEnabledArgs { PartId = "5", Enabled = true });

            Assert.Equal("5", actuator.LastSetServoMotorPartId);
            Assert.True(actuator.LastSetServoMotorEngaged);
        }

        [Fact]
        public void HandleServoSetMotorSurfacesTheActuatorsModeUnavailableError()
        {
            var actuator = new FakeRoboticsActuator { SetServoMotorResult = CommandResult.Fail(CommandErrorCode.ModeUnavailable) };

            var result = RoboticsCommandProvider.HandleServoSetMotor(actuator, new ServoSetEnabledArgs { PartId = "5", Enabled = true });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.ModeUnavailable, result.ErrorCode);
        }

        [Fact]
        public void HandleServoSetLockPassesLockedThroughAsAbsoluteState()
        {
            var actuator = new FakeRoboticsActuator();

            RoboticsCommandProvider.HandleServoSetLock(actuator, new ServoSetEnabledArgs { PartId = "6", Enabled = false });

            Assert.Equal("6", actuator.LastSetServoLockPartId);
            Assert.False(actuator.LastSetServoLockLocked);
        }

        [Fact]
        public void HandleServoSetLockRejectsEmptyPartIdBeforeEverCallingTheActuator()
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleServoSetLock(actuator, new ServoSetEnabledArgs { PartId = "", Enabled = true });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
            Assert.Null(actuator.LastSetServoLockPartId);
        }


        [Fact]
        public void HandleRotorSetRpmLimitPassesPartIdAndValueThrough()
        {
            var actuator = new FakeRoboticsActuator();

            RoboticsCommandProvider.HandleRotorSetRpmLimit(actuator, new RotorSetRpmLimitArgs { PartId = "9", Rpm = 180.0 });

            Assert.Equal("9", actuator.LastSetRotorRpmLimitPartId);
            Assert.Equal(180.0, actuator.LastSetRotorRpmLimitValue);
        }

        [Fact]
        public void HandleRotorSetRpmLimitSurfacesTheActuatorsModeUnavailableError()
        {
            var actuator = new FakeRoboticsActuator { SetRotorRpmLimitResult = CommandResult.Fail(CommandErrorCode.ModeUnavailable) };

            var result = RoboticsCommandProvider.HandleRotorSetRpmLimit(actuator, new RotorSetRpmLimitArgs { PartId = "9", Rpm = 180.0 });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.ModeUnavailable, result.ErrorCode);
        }


        [Theory]
        [InlineData(0.0)]
        [InlineData(50.0)]
        [InlineData(100.0)]
        public void HandleRotorSetTorqueLimitCallsActuatorForInRangeValues(double value)
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorSetTorqueLimit(actuator, new RotorSetTorqueLimitArgs { PartId = "3", Percent = value });

            Assert.Equal(value, actuator.LastSetRotorTorqueLimitValue);
            Assert.True(result.Success);
        }

        [Theory]
        [InlineData(-0.1)]
        [InlineData(100.1)]
        [InlineData(250.0)]
        public void HandleRotorSetTorqueLimitRejectsOutOfRangeValuesBeforeEverCallingTheActuator(double value)
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorSetTorqueLimit(actuator, new RotorSetTorqueLimitArgs { PartId = "3", Percent = value });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.Range, result.ErrorCode);
            Assert.Null(actuator.LastSetRotorTorqueLimitValue);
        }


        [Theory]
        [InlineData(0.0)]
        [InlineData(100.0)]
        [InlineData(200.0)]
        public void HandleRotorSetBrakeCallsActuatorForInRangeValues(double value)
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorSetBrake(actuator, new RotorSetBrakeArgs { PartId = "3", Percent = value });

            Assert.Equal(value, actuator.LastSetRotorBrakeValue);
            Assert.True(result.Success);
        }

        [Theory]
        [InlineData(-0.1)]
        [InlineData(200.1)]
        [InlineData(1000.0)]
        public void HandleRotorSetBrakeRejectsOutOfRangeValuesBeforeEverCallingTheActuator(double value)
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorSetBrake(actuator, new RotorSetBrakeArgs { PartId = "3", Percent = value });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.Range, result.ErrorCode);
            Assert.Null(actuator.LastSetRotorBrakeValue);
        }


        [Fact]
        public void HandleRotorSetMotorPassesEnabledThroughAsAbsoluteState()
        {
            var actuator = new FakeRoboticsActuator();

            RoboticsCommandProvider.HandleRotorSetMotor(actuator, new ServoSetEnabledArgs { PartId = "11", Enabled = false });

            Assert.Equal("11", actuator.LastSetRotorMotorPartId);
            Assert.False(actuator.LastSetRotorMotorEngaged);
        }

        [Fact]
        public void HandleRotorSetLockPassesLockedThroughAsAbsoluteState()
        {
            var actuator = new FakeRoboticsActuator();

            RoboticsCommandProvider.HandleRotorSetLock(actuator, new ServoSetEnabledArgs { PartId = "12", Enabled = true });

            Assert.Equal("12", actuator.LastSetRotorLockPartId);
            Assert.True(actuator.LastSetRotorLockLocked);
        }


        [Fact]
        public void HandleRotorReversePassesPartIdThrough()
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorReverse(actuator, new RotorReverseArgs { PartId = "8" });

            Assert.Equal("8", actuator.LastReverseRotorPartId);
            Assert.True(result.Success);
        }

        [Fact]
        public void HandleRotorReverseRejectsEmptyPartIdBeforeEverCallingTheActuator()
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorReverse(actuator, new RotorReverseArgs { PartId = "" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
            Assert.Null(actuator.LastReverseRotorPartId);
        }

        [Fact]
        public void HandleRotorReverseSurfacesTheActuatorsNotFoundError()
        {
            var actuator = new FakeRoboticsActuator { ReverseRotorResult = CommandResult.Fail(CommandErrorCode.NotFound) };

            var result = RoboticsCommandProvider.HandleRotorReverse(actuator, new RotorReverseArgs { PartId = "does-not-exist" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
        }

        [Theory]
        [InlineData(true)]
        [InlineData(false)]
        public void HandleRotorSetDirectionPassesThePartAndTheDirectionThrough(bool counterClockwise)
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorSetDirection(
                actuator, new RotorSetDirectionArgs { PartId = "8", CounterClockwise = counterClockwise });

            Assert.True(result.Success);
            Assert.Equal("8", actuator.LastSetRotorDirectionPartId);
            Assert.Equal(counterClockwise, actuator.LastSetRotorDirectionCounterClockwise);
        }

        [Fact]
        public void HandleRotorSetDirectionRejectsEmptyPartIdBeforeEverCallingTheActuator()
        {
            var actuator = new FakeRoboticsActuator();

            var result = RoboticsCommandProvider.HandleRotorSetDirection(
                actuator, new RotorSetDirectionArgs { PartId = "", CounterClockwise = true });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
            Assert.Null(actuator.LastSetRotorDirectionPartId);
        }

        [Fact]
        public void HandleRotorSetDirectionSurfacesTheActuatorsNotFoundError()
        {
            var actuator = new FakeRoboticsActuator { SetRotorDirectionResult = CommandResult.Fail(CommandErrorCode.NotFound) };

            var result = RoboticsCommandProvider.HandleRotorSetDirection(
                actuator, new RotorSetDirectionArgs { PartId = "does-not-exist" });

            Assert.False(result.Success);
            Assert.Equal(CommandErrorCode.NotFound, result.ErrorCode);
        }
    }
}
