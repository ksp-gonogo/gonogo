using System;
using Expansions.Serenity;
using Sitrep.Contract;
using Sitrep.Host;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// The real <see cref="IRoboticsActuator"/>: the actuation counterpart of
    /// <see cref="KspHost.BuildPartsRobotics"/>'s read scan. Resolves the
    /// target part by <c>flightID.ToString()</c> across
    /// <see cref="ActiveVesselScope.Current"/>'s parts (the same join key the read side
    /// stamps on each <c>parts.robotics</c> entry), dispatches on the concrete
    /// Breaking Ground servo subtype (<see cref="ModuleRoboticServoRotor"/>/
    /// <see cref="ModuleRoboticServoHinge"/>/<see cref="ModuleRoboticRotationServo"/>/
    /// <see cref="ModuleRoboticServoPiston"/>, all subclasses of
    /// <see cref="BaseServo"/>), and applies the change.
    ///
    /// <para><b>Field writes go through <c>BaseField.SetValue</c>, never a bare
    /// assignment.</b> Every actuating servo field (<c>rpmLimit</c>,
    /// <c>brakePercentage</c>, <c>rotateCounterClockwise</c>,
    /// <c>servoMotorLimit</c>, <c>targetAngle</c>, <c>targetExtension</c>) is a
    /// <c>KSPField</c> whose live effect is driven by an <c>OnValueModified</c>
    /// callback wired in the module's <c>OnStart</c> (e.g. rotor
    /// <c>rpmLimit -&gt; ModifyRPMLimits</c>, <c>rotateCounterClockwise -&gt;
    /// ModifyDirection</c>, hinge <c>targetAngle -&gt; ModifyTargetAngle</c>).
    /// A bare <c>module.rpmLimit = value</c> sets the backing field but never
    /// fires that callback, so a running servo silently ignores it.
    /// <c>BaseField.SetValue(value, host)</c> assigns the field and invokes
    /// <c>OnValueModified</c>, so the change actually takes effect, confirmed
    /// against this KSP version's decompiled <c>BaseField.SetValue</c>. The
    /// four lock/motor operations (<c>EngageServoLock</c>/<c>DisengageServoLock</c>/
    /// <c>EngageMotor</c>/<c>DisengageMotor</c>) are real methods, not fields,
    /// so those are direct calls.</para>
    ///
    /// <para>Like <see cref="KspVesselActuator"/>, every method here runs on the
    /// Unity main thread (the <see cref="ChannelEngine"/> command pump marshals
    /// handlers onto <c>GonogoAddon.FixedUpdate</c>), and every failure is a
    /// typed <see cref="CommandResult"/> rather than a thrown exception.</para>
    /// </summary>
    public sealed class KspRoboticsActuator : IRoboticsActuator
    {
        public CommandResult SetServoAngle(string partId, double degrees) => WithServo(partId, servo =>
        {
            var refusal = DrivableRefusal(servo);
            if (refusal != null)
            {
                return refusal;
            }

            // A rotation servo is a sibling of the hinge, not a subclass. Its
            // targetAngle wires OnValueModified -> ModifyTargetAngle exactly as
            // the hinge's does, so both are driven through the same field.
            if (servo is ModuleRoboticServoHinge hinge)
            {
                hinge.Fields["targetAngle"].SetValue((float)degrees, hinge);
                return CommandResult.Ok();
            }
            if (servo is ModuleRoboticRotationServo rotation)
            {
                rotation.Fields["targetAngle"].SetValue((float)degrees, rotation);
                return CommandResult.Ok();
            }

            return CommandResult.Fail(
                CommandErrorCode.CapabilityMismatch, "this servo has no angle to drive: it is a piston");
        });

        public CommandResult SetServoExtension(string partId, double metres) => WithServo(partId, servo =>
        {
            var refusal = DrivableRefusal(servo);
            if (refusal != null)
            {
                return refusal;
            }

            if (servo is ModuleRoboticServoPiston piston)
            {
                piston.Fields["targetExtension"].SetValue((float)metres, piston);
                return CommandResult.Ok();
            }

            return CommandResult.Fail(
                CommandErrorCode.CapabilityMismatch, "this servo has no extension to drive: it is a hinge or rotation servo");
        });

        /// <summary>
        /// The part's own module list is the authority on what a servo can be
        /// told, and none of these resolve by waiting. A refusal rather than a
        /// silent no-op, so the operator learns the control does not apply to
        /// this part.
        /// </summary>
        private static CommandResult? DrivableRefusal(BaseServo servo)
        {
            if (servo is ModuleRoboticServoRotor)
            {
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch, "a rotor spins freely and holds no target");
            }
            if (!servo.servoIsMotorized)
            {
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch, "this servo has no motor to drive it");
            }
            return null;
        }

        public CommandResult SetServoMotor(string partId, bool engaged) => WithServo(partId, servo =>
        {
            if (!servo.servoIsMotorized)
            {
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch, "this servo has no motor to engage");
            }
            if (engaged)
            {
                servo.EngageMotor();
            }
            else
            {
                servo.DisengageMotor();
            }
            return CommandResult.Ok();
        });

        public CommandResult SetServoLock(string partId, bool locked) => WithServo(partId, servo =>
        {
            if (locked)
            {
                servo.EngageServoLock();
            }
            else
            {
                servo.DisengageServoLock();
            }
            return CommandResult.Ok();
        });

        public CommandResult SetRotorRpmLimit(string partId, double value) => WithRotor(partId, rotor =>
        {
            rotor.Fields["rpmLimit"].SetValue((float)value, rotor);
            return CommandResult.Ok();
        });

        // The torque-limit percentage maps to BaseServo.servoMotorLimit (0–100),
        // NOT ModuleRoboticServoRotor.maxTorque.
        public CommandResult SetRotorTorqueLimit(string partId, double value) => WithRotor(partId, rotor =>
        {
            rotor.Fields["servoMotorLimit"].SetValue((float)value, rotor);
            return CommandResult.Ok();
        });

        public CommandResult SetRotorBrake(string partId, double value) => WithRotor(partId, rotor =>
        {
            rotor.Fields["brakePercentage"].SetValue((float)value, rotor);
            return CommandResult.Ok();
        });

        public CommandResult SetRotorMotor(string partId, bool engaged) => WithRotor(partId, rotor =>
        {
            if (!rotor.servoIsMotorized)
            {
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch, "this rotor has no motor to engage");
            }
            if (engaged)
            {
                rotor.EngageMotor();
            }
            else
            {
                rotor.DisengageMotor();
            }
            return CommandResult.Ok();
        });

        public CommandResult SetRotorLock(string partId, bool locked) => WithRotor(partId, rotor =>
        {
            if (locked)
            {
                rotor.EngageServoLock();
            }
            else
            {
                rotor.DisengageServoLock();
            }
            return CommandResult.Ok();
        });

        // "Reverse" flips the spin direction: rotateCounterClockwise, whose
        // OnValueModified callback (ModifyDirection) is what actually re-drives
        // the running rotor. inverted is a separate axis-invert flag and is NOT
        // what the reverse button targets. Read the live value through the field
        // and write its negation back through the same field so the callback
        // fires.
        public CommandResult ReverseRotor(string partId) => WithRotor(partId, rotor =>
        {
            var field = rotor.Fields["rotateCounterClockwise"];
            var current = field.GetValue<bool>(rotor);
            field.SetValue(!current, rotor);
            return CommandResult.Ok();
        });

        // Written through the field, as in ReverseRotor, so ModifyDirection re-drives a running rotor.
        public CommandResult SetRotorDirection(string partId, bool counterClockwise) => WithRotor(partId, rotor =>
        {
            var field = rotor.Fields["rotateCounterClockwise"];
            if (field.GetValue<bool>(rotor) != counterClockwise)
            {
                field.SetValue(counterClockwise, rotor);
            }
            return CommandResult.Ok();
        });

        /// <summary>
        /// Resolves <paramref name="partId"/> to a part on the active vessel and
        /// hands its first <see cref="BaseServo"/> module to
        /// <paramref name="action"/>. <see cref="CommandErrorCode.NoVessel"/>
        /// when there's no active vessel, <see cref="CommandErrorCode.NotFound"/>
        /// when no part carries the id or the part has no servo module.
        /// </summary>
        private static CommandResult WithServo(string partId, Func<BaseServo, CommandResult> action)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null || vessel.parts == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            var part = FindPart(vessel, partId);
            if (part == null || part.Modules == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            var servos = part.Modules.GetModules<BaseServo>();
            if (servos == null || servos.Count == 0 || servos[0] == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            return action(servos[0]);
        }

        /// <summary>
        /// Rotor-specific twin of <see cref="WithServo"/>. A part that resolves
        /// but is a hinge/piston rather than a rotor is a subtype mismatch and
        /// comes back <see cref="CommandErrorCode.CapabilityMismatch"/>: an
        /// unknown id is still <see cref="CommandErrorCode.NotFound"/>.
        /// </summary>
        private static CommandResult WithRotor(string partId, Func<ModuleRoboticServoRotor, CommandResult> action)
        {
            var vessel = ActiveVesselScope.Current;
            if (vessel == null || vessel.parts == null)
            {
                return CommandResult.Fail(CommandErrorCode.NoVessel);
            }

            var part = FindPart(vessel, partId);
            if (part == null || part.Modules == null)
            {
                return CommandResult.Fail(CommandErrorCode.NotFound);
            }

            var rotors = part.Modules.GetModules<ModuleRoboticServoRotor>();
            if (rotors == null || rotors.Count == 0 || rotors[0] == null)
            {
                return CommandResult.Fail(
                    CommandErrorCode.CapabilityMismatch, "this part is not a rotor");
            }

            return action(rotors[0]);
        }

        private static Part? FindPart(Vessel vessel, string partId)
        {
            foreach (var part in vessel.parts)
            {
                if (part == null)
                {
                    continue;
                }
                // Mirror the read side's join key (KspHost.BuildPartsRobotics):
                // flightID is 0 until the part loads into flight, so skip the
                // uninitialized sentinel rather than matching "0".
                if (part.flightID != 0 && part.flightID.ToString() == partId)
                {
                    return part;
                }
            }
            return null;
        }
    }
}
