using System.Collections.Generic;
using UnityEngine;

namespace Gonogo.KSP
{
    /// <summary>One transform a gimbal turns, as it stands now, and the rotation the game turns it from.</summary>
    internal readonly struct GimbalJoint
    {
        public GimbalJoint(Vector3 pivot, Quaternion parent, Quaternion now, Quaternion rest)
        {
            Pivot = pivot;
            Parent = parent;
            Now = now;
            Rest = rest;
        }

        /// <summary>Where the transform is, in world space.</summary>
        public Vector3 Pivot { get; }

        /// <summary>The world rotation of the transform's parent.</summary>
        public Quaternion Parent { get; }

        /// <summary>The transform's own world rotation.</summary>
        public Quaternion Now { get; }

        /// <summary>The transform's local rotation with the controls centred.</summary>
        public Quaternion Rest { get; }
    }

    /// <summary>Where a nozzle stands with its gimbal centred, worked out from where it stands now.</summary>
    internal static class GimbalRest
    {
        /// <summary>
        /// Moves <paramref name="position"/> and <paramref name="axis"/>, both in world
        /// space, to where they are with every joint at rest. The joints run from the
        /// nozzle towards the part's root: turning one back carries everything under it
        /// round its pivot and leaves the joints above it where they were.
        /// </summary>
        public static void Centre(IEnumerable<GimbalJoint> joints, ref Vector3 position, ref Vector3 axis)
        {
            foreach (var joint in joints)
            {
                var back = joint.Parent * joint.Rest * Conjugate(joint.Now);
                position = joint.Pivot + (back * (position - joint.Pivot));
                axis = back * axis;
            }
        }

        /* The inverse of a unit rotation, without Quaternion.Inverse, which only runs inside the engine. */
        private static Quaternion Conjugate(Quaternion q) => new Quaternion(-q.x, -q.y, -q.z, q.w);
    }
}
