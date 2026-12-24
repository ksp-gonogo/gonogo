using System;
using System.Collections.Generic;
using System.Globalization;
using Expansions.Serenity;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>parts.robotics</c> capture's per-part half: given one part's
    /// Breaking Ground servo modules, produce the raw wire entries
    /// <c>Sitrep.Host.BreakingGroundViewProvider.BuildRobotics</c> maps onto
    /// the <c>robotics.servos</c> Topic.
    ///
    /// <para>Carved out of <see cref="KspHost"/> so it depends on nothing but
    /// <see cref="BaseServo"/> and its subclasses - the same discipline as
    /// <c>CommNetOcclusion.cs</c> and <c>PlanOwner.cs</c>, and for a sharper
    /// reason here: <c>KspHost.BuildPartsRobotics</c> walks a live
    /// <c>Vessel</c>, so a headless test can never enter it, while the kind
    /// mapping this file owns is exactly the part that has been wrong.</para>
    /// </summary>
    public static class ServoCapture
    {
        /// <summary>
        /// The kind published for a <see cref="BaseServo"/> whose concrete
        /// class this capture does not recognise: a part pack's own servo, or
        /// one a later KSP adds. It reaches the operator with every reading
        /// <see cref="BaseServo"/> itself carries, which is the whole of what
        /// can honestly be said about it.
        /// </summary>
        public const string UnnamedKind = "servo";

        /// <summary>
        /// Every servo on one part, as raw wire entries. Discovery of which
        /// modules these are is the caller's <c>GetModules&lt;BaseServo&gt;</c>
        /// call: this takes the base type so a servo kind can never be lost
        /// before it arrives.
        /// </summary>
        public static List<object?> BuildEntries(IEnumerable<BaseServo>? servos, string partName, string? partId)
        {
            var entries = new List<object?>();
            if (servos == null)
            {
                return entries;
            }

            foreach (var servo in servos)
            {
                // `is null`, not `== null`: BaseServo inherits UnityEngine.Object's
                // overloaded operator, which calls a module with no native peer
                // null even though the reference is live. Everything read below
                // is a plain managed field, so a module whose GameObject has
                // gone still has readings worth publishing, and a servo the
                // operator can see is the whole point of this file.
                if (servo is null)
                {
                    continue;
                }

                entries.Add(BuildServoEntry(servo, partName, partId));
            }

            return entries;
        }

        /// <summary>
        /// One servo of a craft on rails: its settings and where its joint stands as the save
        /// has them in <paramref name="saved"/>, over <paramref name="built"/>, the servo of the
        /// part's prefab, which a loading servo starts from. What only a running servo has (its
        /// motor's state, a rotor's speed and output) is null, and so is a position the save
        /// does not hold.
        /// </summary>
        public static Dictionary<string, object?> BuildSavedEntry(BaseServo built, ConfigNode? saved, string partName, string? partId)
        {
            var entry = BlankEntry(partName, partId);
            entry["type"] = UnnamedKind;
            entry["servoIsLocked"] = Flag(saved, "servoIsLocked", built.servoIsLocked);
            entry["servoIsMotorized"] = Flag(saved, "servoIsMotorized", built.servoIsMotorized);
            entry["servoMotorIsEngaged"] = Flag(saved, "servoMotorIsEngaged", built.servoMotorIsEngaged);
            entry["servoMotorLimit"] = Number(saved, "servoMotorLimit", built.servoMotorLimit);

            switch (built)
            {
                case ModuleRoboticServoRotor rotor:
                    entry["type"] = "rotor";
                    entry["rpmLimit"] = Number(saved, "rpmLimit", rotor.rpmLimit);
                    entry["brakePercentage"] = Number(saved, "brakePercentage", rotor.brakePercentage);
                    entry["counterClockwise"] = Flag(saved, "rotateCounterClockwise", rotor.rotateCounterClockwise);
                    /* Not saved: the game works it out from the motor's size each time the part loads. */
                    entry["maxTorque"] = rotor.maxMotorOutput * (Number(saved, "servoMotorSize", rotor.servoMotorSize) * 0.01);
                    break;
                case ModuleRoboticServoHinge hinge:
                    entry["type"] = "hinge";
                    entry["currentAngle"] = SavedAngle(saved, hinge.mainAxis) + hinge.modelInitialAngle;
                    entry["targetAngle"] = Number(saved, "targetAngle", hinge.targetAngle);
                    entry["traverseVelocity"] = Number(saved, "traverseVelocity", hinge.traverseVelocity);
                    break;
                case ModuleRoboticRotationServo rotation:
                    entry["type"] = "rotationServo";
                    entry["currentAngle"] = SavedAngle(saved, rotation.mainAxis);
                    entry["targetAngle"] = Number(saved, "targetAngle", rotation.targetAngle);
                    entry["traverseVelocity"] = Number(saved, "traverseVelocity", rotation.traverseVelocity);
                    break;
                case ModuleRoboticServoPiston piston:
                    entry["type"] = "piston";
                    entry["currentExtension"] = SavedExtension(saved, piston.mainAxis);
                    entry["targetExtension"] = Number(saved, "targetExtension", piston.targetExtension);
                    entry["traverseVelocity"] = Number(saved, "traverseVelocity", piston.traverseVelocity);
                    break;
            }

            return entry;
        }

        /*
         * The turn of the joint about its own axis as the game reads it off the loaded part:
         * the Euler angle about that axis (Unity's order, z then x then y) in -180 to 180.
         * Worked out here because Unity's own conversion needs the engine running.
         */
        private static double? SavedAngle(ConfigNode? saved, string axis)
        {
            if (Components(saved, "servoTransformRotation", 4) is not { } q)
            {
                return null;
            }

            var length = Math.Sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
            /* A servo that never started is saved with no rotation at all. */
            if (length < 0.5)
            {
                return null;
            }

            var (x, y, z, w) = (q[0] / length, q[1] / length, q[2] / length, q[3] / length);
            var radians = axis switch
            {
                "X" => Math.Asin(Math.Max(-1.0, Math.Min(1.0, 2.0 * (w * x - y * z)))),
                "Y" => Math.Atan2(2.0 * (w * y + x * z), 1.0 - 2.0 * (x * x + y * y)),
                "Z" => Math.Atan2(2.0 * (w * z + x * y), 1.0 - 2.0 * (x * x + z * z)),
                _ => 0.0,
            };
            return radians * 180.0 / Math.PI;
        }

        private static double? SavedExtension(ConfigNode? saved, string axis)
        {
            /* The two are saved together, and an unset place reads as fully in where an unset rotation cannot be mistaken. */
            if (SavedAngle(saved, axis) == null || Components(saved, "servoTransformPosition", 3) is not { } position)
            {
                return null;
            }

            return axis switch
            {
                "X" => position[0],
                "Y" => position[1],
                "Z" => position[2],
                _ => 0.0,
            };
        }

        private static double[]? Components(ConfigNode? saved, string name, int count)
        {
            var parts = saved?.GetValue(name)?.Split(',');
            if (parts == null || parts.Length != count)
            {
                return null;
            }

            var values = new double[count];
            for (var i = 0; i < count; i++)
            {
                if (!double.TryParse(parts[i], NumberStyles.Float, CultureInfo.InvariantCulture, out values[i]))
                {
                    return null;
                }
            }

            return values;
        }

        private static double Number(ConfigNode? saved, string name, float built) =>
            double.TryParse(saved?.GetValue(name), NumberStyles.Float, CultureInfo.InvariantCulture, out var value) ? value : built;

        private static bool Flag(ConfigNode? saved, string name, bool built) =>
            bool.TryParse(saved?.GetValue(name), out var value) ? value : built;

        private static Dictionary<string, object?> BlankEntry(string partName, string? partId) => new Dictionary<string, object?>
        {
            ["partName"] = partName,
            ["partId"] = partId,
            ["type"] = null,
            ["servoIsLocked"] = null,
            ["servoIsMotorized"] = null,
            ["servoMotorIsEngaged"] = null,
            ["servoMotorLimit"] = null,
            ["motorState"] = null,
            ["currentAngle"] = null,
            ["targetAngle"] = null,
            ["traverseVelocity"] = null,
            ["currentRPM"] = null,
            ["rpmLimit"] = null,
            ["normalizedOutput"] = null,
            ["brakePercentage"] = null,
            ["currentExtension"] = null,
            ["targetExtension"] = null,
            ["counterClockwise"] = null,
            ["maxTorque"] = null,
        };

        private static Dictionary<string, object?> BuildServoEntry(BaseServo servo, string partName, string? partId)
        {
            var entry = BlankEntry(partName, partId);
            entry["servoIsLocked"] = servo.servoIsLocked;
            entry["servoIsMotorized"] = servo.servoIsMotorized;
            entry["servoMotorIsEngaged"] = servo.servoMotorIsEngaged;
            entry["servoMotorLimit"] = (double)servo.servoMotorLimit;
            entry["motorState"] = servo.motorState;

            if (servo is ModuleRoboticServoRotor rotor)
            {
                entry["type"] = "rotor";
                entry["currentRPM"] = (double)rotor.currentRPM;
                entry["rpmLimit"] = (double)rotor.rpmLimit;
                entry["normalizedOutput"] = (double)rotor.normalizedOutput;
                entry["brakePercentage"] = (double)rotor.brakePercentage;
                entry["counterClockwise"] = rotor.rotateCounterClockwise;
                entry["maxTorque"] = (double)rotor.maxTorque;
                return entry;
            }

            if (servo is ModuleRoboticServoHinge hinge)
            {
                entry["type"] = "hinge";
                entry["currentAngle"] = (double)hinge.currentAngle;
                entry["targetAngle"] = (double)hinge.targetAngle;
                entry["traverseVelocity"] = (double)hinge.traverseVelocity;
                return entry;
            }

            // A SIBLING of the hinge under BaseServo, not a subclass of it,
            // which is how every rotation servo on every craft went missing:
            // a scan for hinges never sees one. It drives to an angle exactly
            // as a hinge does, so it reports the same readings under its own
            // kind - a hinge and a rotation servo are different parts and an
            // operator picking one to move has to be able to tell them apart.
            if (servo is ModuleRoboticRotationServo rotation)
            {
                entry["type"] = "rotationServo";
                entry["currentAngle"] = (double)rotation.currentAngle;
                entry["targetAngle"] = (double)rotation.targetAngle;
                entry["traverseVelocity"] = (double)rotation.traverseVelocity;
                return entry;
            }

            if (servo is ModuleRoboticServoPiston piston)
            {
                entry["type"] = "piston";
                entry["traverseVelocity"] = (double)piston.traverseVelocity;
                entry["currentExtension"] = (double)piston.currentExtension;
                entry["targetExtension"] = (double)piston.targetExtension;
                return entry;
            }

            // A BaseServo of some kind this build has never heard of: a part
            // pack's own, or one a later KSP adds. It reaches the operator
            // with the readings BaseServo itself carries rather than being
            // dropped, because a servo nobody can see is the worse failure and
            // the one this file exists to have stopped.
            entry["type"] = UnnamedKind;
            return entry;
        }
    }
}
