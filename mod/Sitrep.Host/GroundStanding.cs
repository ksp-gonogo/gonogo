using System;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// Whether one craft is on the ground, read frame after frame. KSP calls a craft
    /// landed only in a frame where one of its parts touches the ground, so a craft
    /// rolling or settling in low gravity is landed and flying by turns. Here a
    /// craft that has touched the ground stays on it while the flight it is in
    /// cannot carry it clear: no engine lifts it, it moves no faster than a walk, and
    /// it will rise no higher than <see cref="BounceHeight"/>.
    ///
    /// <para>A craft is only put on the ground by the game's own word for it, so a
    /// descent never reads as down before its touchdown, and once off it stays off
    /// until it touches again.</para>
    /// </summary>
    public sealed class GroundStanding
    {
        /// <summary>m, how far a craft's lowest point may rise and still be on the ground.</summary>
        public const double BounceHeight = 0.5;

        /// <summary>m/s over the ground, above which a craft off the ground is flying.</summary>
        public const double BounceSpeed = 1.5;

        /// <summary>How a craft the game does not call landed is moving.</summary>
        public readonly struct Flight
        {
            /// <param name="lowestPointHeight">m, the craft's lowest point above the terrain.</param>
            /// <param name="verticalSpeed">m/s, positive upwards.</param>
            /// <param name="surfaceSpeed">m/s, the whole speed relative to the ground.</param>
            /// <param name="gravity">m/s², at the craft.</param>
            /// <param name="driven">True while an engine or the craft's translation thrusters push it.</param>
            public Flight(double lowestPointHeight, double verticalSpeed, double surfaceSpeed, double gravity, bool driven)
            {
                _lowestPointHeight = lowestPointHeight;
                _verticalSpeed = verticalSpeed;
                _surfaceSpeed = surfaceSpeed;
                _gravity = gravity;
                _driven = driven;
            }

            private readonly double _lowestPointHeight;
            private readonly double _verticalSpeed;
            private readonly double _surfaceSpeed;
            private readonly double _gravity;
            private readonly bool _driven;

            internal bool IsBounce
            {
                get
                {
                    if (_driven || !(_gravity > 0.0) || !(_surfaceSpeed <= BounceSpeed))
                    {
                        return false;
                    }
                    var rising = _verticalSpeed <= 0.0 ? 0.0 : _verticalSpeed;
                    // A height or speed that is not a number fails the comparison
                    return _lowestPointHeight + rising * rising / (2.0 * _gravity) <= BounceHeight;
                }
            }
        }

        private bool _landed;

        /// <summary><see cref="Read(Situation, Func{Flight?})"/>, by KSP's own name for the situation (<c>LANDED</c>).</summary>
        public bool Read(string said, Func<Flight?> flight) => Read(SharedMappers.ParseSituation(said), flight);

        /// <summary>
        /// Takes the next reading and says whether the craft is on the ground.
        /// Reading the same frame twice gives the same answer.
        /// </summary>
        /// <param name="said">The game's own situation. A craft afloat or on the pad is on the ground exactly while the game says so.</param>
        /// <param name="flight">How the craft is moving, asked for only when the answer turns on it. Null when it is not known, which leaves the game's word.</param>
        public bool Read(Situation said, Func<Flight?> flight)
        {
            if (said == Situation.Landed)
            {
                _landed = true;
                return true;
            }
            if (said == Situation.Splashed || said == Situation.PreLaunch)
            {
                _landed = false;
                return true;
            }
            _landed = _landed && flight() is { IsBounce: true };
            return _landed;
        }
    }
}
