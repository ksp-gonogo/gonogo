using System;
using Sitrep.Host.Comms;

namespace Sitrep.Host
{
    /// <summary>
    /// One canopy whose drag the game works out from its area rather than from
    /// the part's drag cubes, as RealChute's do. Its drag is never in the drag
    /// the game measures for the part, so it has to be added to it. Every value
    /// is null where it could not be read.
    /// </summary>
    public sealed class AreaCanopy
    {
        /// <summary>The mod's own name for how far it has opened: <c>STOWED</c>, <c>PREDEPLOYED</c>, <c>LOWDEPLOYED</c> (opening straight to full), <c>DEPLOYED</c> or <c>CUT</c>.</summary>
        public string? State { get; set; }

        /// <summary>Whether a packed canopy is waiting for its height and air to open.</summary>
        public bool? Armed { get; set; }

        public double? DragCoefficient { get; set; }

        /// <summary>Its area as a streamer, in m².</summary>
        public double? PartOpenArea { get; set; }

        /// <summary>Its area fully open, in m².</summary>
        public double? FullyOpenArea { get; set; }

        /// <summary>Its area at this moment, in m².</summary>
        public double? AreaNow { get; set; }

        /// <summary>How long it takes to open as a streamer, in seconds.</summary>
        public double? PartOpenSeconds { get; set; }

        /// <summary>How long it takes from a streamer to fully open, in seconds.</summary>
        public double? FullyOpenSeconds { get; set; }

        /// <summary>How long it has been opening at its present stage, in seconds; negative while the stage before is still playing out.</summary>
        public double? SecondsIntoStage { get; set; }

        /// <summary>The height above the ground, in metres, below which it opens fully.</summary>
        public double? FullyOpensBelow { get; set; }

        /// <summary>The height above the ground, in metres, at which it is cut away; null for one that is not set to cut.</summary>
        public double? CutsBelow { get; set; }

        /// <summary>The least air pressure it opens in, in atmospheres; null for one that opens by height.</summary>
        public double? OpensAtPressure { get; set; }

        /// <summary>The height above the ground, in metres, below which one that opens by height may open; null for one that opens by pressure.</summary>
        public double? OpensBelow { get; set; }

        /// <summary>Whether it opens as a streamer first wherever it is, its diameter growing evenly through each stage. A canopy that does not follows RealChute's rules: straight to full below the height it opens fully at, growing slowly and then fast.</summary>
        public bool GrowsByDiameter { get; set; }

        /// <summary>The drag it gives now, in kN: zero while packed or once cut, null when it is open and its size could not be read.</summary>
        public double? ForceKn(double density, double speed)
        {
            if (State == "STOWED" || State == "CUT")
            {
                return 0.0;
            }
            return State == null ? null : density * speed * speed * DragCoefficient * AreaNow / 2000.0;
        }

        /// <summary>What it reports about itself, in the words the stock parachutes use.</summary>
        public ParachuteReading Reading() => new ParachuteReading(Deployment(), null, FullyOpensBelow);

        private string Deployment()
        {
            switch (State)
            {
                case "STOWED":
                    return Armed == null ? ParachuteSummary.Unknown : Armed.Value ? "armed" : "stowed";
                case "LOWDEPLOYED":
                case "PREDEPLOYED":
                    return "semi-deployed";
                case "DEPLOYED":
                    return "deployed";
                case "CUT":
                    return "cut";
                default:
                    return ParachuteSummary.Unknown;
            }
        }

        /// <summary>
        /// What it has still to do on the way down: open further, or be cut away.
        /// </summary>
        /// <param name="mass">The craft's mass, in tonnes.</param>
        /// <param name="height">The craft's height above the ground, in metres.</param>
        /// <param name="pressureAt">Air pressure, in atmospheres, at a height above the ground.</param>
        /// <param name="opening">Null when nothing about it changes before the ground.</param>
        /// <returns>False when that cannot be known because something it depends on could not be read.</returns>
        public bool TryOpening(double mass, double height, Func<double, double> pressureAt, out OpeningCanopy? opening)
        {
            opening = null;
            switch (State)
            {
                case "CUT":
                    return true;
                case "STOWED":
                    return Armed.HasValue && (!Armed.Value || TryPacked(mass, height, pressureAt, out opening));
                case "PREDEPLOYED":
                case "LOWDEPLOYED":
                case "DEPLOYED":
                    return TryOpen(mass, out opening);
                default:
                    return false;
            }
        }

        private bool TryPacked(double mass, double height, Func<double, double> pressureAt, out OpeningCanopy? opening)
        {
            opening = null;
            if (!(PerPressure(PartOpenArea, mass) is { } part) || !(PerPressure(FullyOpenArea, mass) is { } full) ||
                !(FullyOpensBelow is { } fullyBelow) || !(MayOpenBelow(fullyBelow, pressureAt) is { } mayOpenBelow))
            {
                return false;
            }
            double cut = CutsBelow ?? 0.0;
            double opensBelow = Math.Min(fullyBelow, mayOpenBelow);
            if (!(Math.Min(opensBelow, height) > cut))
            {
                return true;
            }
            double partSeconds = PartOpenSeconds ?? 0.0;
            double fullSeconds = FullyOpenSeconds ?? 0.0;

            // A canopy that is a streamer by the time it reaches the height it opens fully at climbs from there; one packed until then climbs from nothing, once the streamer's own opening has played.
            bool streamerFirst = mayOpenBelow > fullyBelow && height > fullyBelow;
            if (streamerFirst)
            {
                opening = OpeningCanopy.Armed(Ramp(part, full, opensBelow, 0.0, fullSeconds, 0.0));
                return true;
            }
            opening = OpeningCanopy.Armed(GrowsByDiameter
                ? Ramp(part, full, opensBelow, partSeconds, fullSeconds, 0.0)
                : Ramp(0.0, full, opensBelow, partSeconds, partSeconds + fullSeconds, 0.0));
            return true;
        }

        private bool TryOpen(double mass, out OpeningCanopy? opening)
        {
            opening = null;
            double into = SecondsIntoStage ?? 0.0;
            double partSeconds = PartOpenSeconds ?? 0.0;
            double fullSeconds = FullyOpenSeconds ?? 0.0;
            bool open = State == "DEPLOYED" && into >= fullSeconds
                || State == "LOWDEPLOYED" && into >= partSeconds + fullSeconds;
            if (open && CutsBelow == null)
            {
                return true;
            }
            if (!(PerPressure(AreaNow, mass) is { } now) || !(PerPressure(PartOpenArea, mass) is { } part) ||
                !(PerPressure(FullyOpenArea, mass) is { } full))
            {
                return false;
            }

            var reading = StillToCome(open, part, full, into);
            if (reading == null)
            {
                return false;
            }
            opening = OpeningCanopy.PartOpen(reading, now);
            return true;
        }

        /// <summary>What a canopy already out has still to do, or null when the height it opens fully at could not be read.</summary>
        private CanopyReading? StillToCome(bool open, double part, double full, double into)
        {
            double partSeconds = PartOpenSeconds ?? 0.0;
            double fullSeconds = FullyOpenSeconds ?? 0.0;
            if (open)
            {
                return Ramp(full, full, CutsBelow ?? 0.0, 0.0, 0.0, 0.0);
            }
            switch (State)
            {
                case "LOWDEPLOYED":
                    return Started(0.0, full, into, partSeconds + fullSeconds);
                case "DEPLOYED":
                    return Started(part, full, into, fullSeconds);
                default:
                    return FullyOpensBelow is { } fullyBelow
                        ? Ramp(part, full, fullyBelow, Math.Max(0.0, partSeconds - into), fullSeconds, 0.0)
                        : null;
            }
        }

        private CanopyReading Started(double from, double to, double into, double seconds) =>
            Ramp(from, to, double.PositiveInfinity, Math.Max(0.0, -into), seconds, seconds > 0.0 ? Math.Max(0.0, into) / seconds : 0.0);

        private CanopyReading Ramp(double from, double to, double opensBelow, double after, double seconds, double start) =>
            new CanopyReading(from, to, opensBelow, null, after, seconds, start, rampShape: GrowsByDiameter ? DiameterRamp(from, to) : progress => Math.Exp((progress - 1.0) * seconds) * progress, cutAltitudeM: CutsBelow);

        /// <summary>The share of the way between two areas a canopy has grown while its diameter grows evenly between theirs.</summary>
        private static Func<double, double> DiameterRamp(double from, double to)
        {
            double start = Math.Sqrt(from);
            double gained = Math.Sqrt(to) - start;
            return progress =>
            {
                double width = start + gained * progress;
                return to > from ? (width * width - from) / (to - from) : progress;
            };
        }

        private double? PerPressure(double? area, double mass) =>
            mass > 0.0 ? DragCoefficient * area / (1000.0 * mass) : null;

        /// <summary>The height below which the canopy's own opening condition is met: infinite where it is met above <paramref name="ceiling"/>, zero where it is never met.</summary>
        private double? MayOpenBelow(double ceiling, Func<double, double> pressureAt)
        {
            if (OpensBelow.HasValue)
            {
                return OpensBelow;
            }
            if (!(OpensAtPressure is { } needed))
            {
                return null;
            }
            if (pressureAt(ceiling) >= needed)
            {
                return double.PositiveInfinity;
            }
            if (!(pressureAt(0.0) >= needed))
            {
                return 0.0;
            }
            double met = 0.0;
            double notMet = ceiling;
            while (notMet - met > 1.0)
            {
                double middle = 0.5 * (met + notMet);
                if (pressureAt(middle) >= needed)
                {
                    met = middle;
                }
                else
                {
                    notMet = middle;
                }
            }
            return met;
        }
    }
}
