using Sitrep.Host.Comms;

namespace Sitrep.Host
{
    /// <summary>A parachute that has still to open fully, with how much of its drag the craft's measured drag already holds.</summary>
    public readonly struct OpeningCanopy
    {
        /// <summary>What it gives part open and fully open, and what decides when it opens.</summary>
        public CanopyReading Reading { get; }

        /// <summary>The acceleration it gives the craft now, per unit of half the air density times the speed squared: zero while it is packed.</summary>
        public double MeasuredPerPressure { get; }

        private OpeningCanopy(CanopyReading reading, double measuredPerPressure)
        {
            Reading = reading;
            MeasuredPerPressure = measuredPerPressure;
        }

        /// <summary>A canopy staged and still packed.</summary>
        public static OpeningCanopy Armed(CanopyReading reading) => new OpeningCanopy(reading, 0.0);

        /// <summary>A canopy open as a streamer, or part way through opening fully.</summary>
        public static OpeningCanopy PartOpen(CanopyReading reading) =>
            new OpeningCanopy(
                reading,
                reading.SemiPerPressure + (reading.FullPerPressure - reading.SemiPerPressure) * StartedShare(reading));

        /// <summary>A canopy open to any extent whose drag now was read directly.</summary>
        public static OpeningCanopy PartOpen(CanopyReading reading, double measuredPerPressure) =>
            new OpeningCanopy(reading, measuredPerPressure);

        private static double StartedShare(CanopyReading reading) =>
            reading.RampStart > 0.0 ? System.Math.Pow(reading.RampStart, reading.RampCurve) : 0.0;
    }
}
