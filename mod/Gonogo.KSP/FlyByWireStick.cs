using System;

namespace Gonogo.KSP
{
    /// <summary>
    /// How the held fly-by-wire axes share pitch, yaw and roll with SAS, which
    /// has written its own figure for all three by the time the override runs.
    ///
    /// <para>With SAS flying, a held axis is the stick's and a centred one is
    /// left as SAS wrote it. With SAS off every axis is the stick's, a centred
    /// one included, so the override owns the craft and the player's own stick
    /// does not reach it.</para>
    ///
    /// <para>Names no KSP type, so a headless test can enter it.</para>
    /// </summary>
    internal readonly struct FlyByWireStick
    {
        private readonly bool _sasFlying;
        private readonly float _pitch;
        private readonly float _yaw;
        private readonly float _roll;
        private readonly float _threshold;

        /// <param name="sasFlying">Whether SAS is writing this craft's axes.</param>
        /// <param name="pitch">The held pitch, -1..1.</param>
        /// <param name="yaw">The held yaw, -1..1.</param>
        /// <param name="roll">The held roll, -1..1.</param>
        /// <param name="threshold">
        /// How far off centre counts as held, SAS's own
        /// <c>controlDetectionThreshold</c>: a stick resting slightly off centre
        /// must not keep SAS from its axis.
        /// </param>
        public FlyByWireStick(bool sasFlying, float pitch, float yaw, float roll, float threshold)
        {
            _sasFlying = sasFlying;
            _pitch = pitch;
            _yaw = yaw;
            _roll = roll;
            _threshold = threshold;
        }

        /// <summary>Whether pitch is being taken from SAS. False with SAS off.</summary>
        public bool TakesPitch => Takes(_pitch);

        /// <summary>Whether yaw is being taken from SAS. False with SAS off.</summary>
        public bool TakesYaw => Takes(_yaw);

        /// <summary>Whether roll is being taken from SAS. False with SAS off.</summary>
        public bool TakesRoll => Takes(_roll);

        /// <summary>
        /// Whether SAS has to be told the craft is being turned by hand. SAS looks
        /// for that on the player's own devices alone, so without being told it
        /// returns the craft to the attitude it held before the axis was moved.
        /// </summary>
        public bool TakesAny => TakesPitch || TakesYaw || TakesRoll;

        /// <summary>The pitch the craft flies, given what the control state holds.</summary>
        public float Pitch(float written) => Flown(_pitch, written);

        /// <summary>The yaw the craft flies, given what the control state holds.</summary>
        public float Yaw(float written) => Flown(_yaw, written);

        /// <summary>The roll the craft flies, given what the control state holds.</summary>
        public float Roll(float written) => Flown(_roll, written);

        private bool Takes(float held) => _sasFlying && Math.Abs(held) > _threshold;

        private float Flown(float held, float written) => _sasFlying && !Takes(held) ? written : held;
    }
}
