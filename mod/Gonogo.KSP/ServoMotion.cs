using System;
using System.Reflection;
using Expansions.Serenity;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>
    /// Where a running Breaking Ground servo is and how fast it turns, read from
    /// its joint. The game's own <c>currentAngle</c> and <c>currentRPM</c> are
    /// written only while the part's menu is open, so in normal flight they hold
    /// whatever they did when it was last shut, or when the craft was loaded.
    /// What the menu copies from is kept up all the time, but is not public. A
    /// member this game version does not have makes its reading null.
    /// </summary>
    public static class ServoMotion
    {
        private const BindingFlags Inherited = BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public;

        private static readonly FieldInfo? MovingPart = Field("movingPartObject", typeof(GameObject));

        private static readonly FieldInfo? TurnRate = Field("transformRateOfMotion", typeof(float));

        private static readonly Func<BaseServo, float>? JointTurn = FindJointTurn();

        /// <summary>Whether this game version has every member the readings come from.</summary>
        public static bool EveryReadingFound => MovingPart != null && TurnRate != null && JointTurn != null;

        /// <summary>The angle a hinge or rotation servo stands at, in degrees, as its part menu would show it. Null for a servo with no joint yet.</summary>
        public static double? Angle(BaseServo servo) => AngleAt(servo, Turn(servo));

        /// <summary>The angle of a servo whose joint is turned <paramref name="turn"/> degrees. A hinge's counts from the angle its model was built at.</summary>
        public static double? AngleAt(BaseServo servo, double? turn) =>
            servo is ModuleRoboticServoHinge hinge ? turn + hinge.modelInitialAngle : turn;

        /// <summary>How fast a rotor turns, in revolutions per minute, as its part menu would show it: never negative, whichever way it turns.</summary>
        public static double? Rpm(ModuleRoboticServoRotor rotor) => TurnRate?.GetValue(rotor) is float rate ? rate : (double?)null;

        /* The game answers zero for a servo with no joint, which would read as a real angle. */
        private static double? Turn(BaseServo servo)
        {
            if (JointTurn == null || MovingPart == null || (MovingPart.GetValue(servo) as GameObject) == null)
            {
                return null;
            }
            return JointTurn(servo);
        }

        private static FieldInfo? Field(string name, Type type)
        {
            var field = typeof(BaseServo).GetField(name, Inherited);
            return field?.FieldType == type ? field : null;
        }

        private static Func<BaseServo, float>? FindJointTurn()
        {
            var method = typeof(BaseServo).GetMethod("currentTransformAngle", Inherited, null, Type.EmptyTypes, null);
            return method == null ? null : (Func<BaseServo, float>?)Delegate.CreateDelegate(typeof(Func<BaseServo, float>), method, false);
        }
    }
}
