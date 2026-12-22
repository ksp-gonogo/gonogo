using System;
using System.Collections.Generic;
using Sitrep.Contract;

namespace Sitrep.Host
{
    /// <summary>
    /// A craft's drag and lift, and the canopies that pull on it outside that
    /// drag, from whichever source the game flies the craft with: its own
    /// aerodynamics, or the elected model that stands in for them. The drag and
    /// the lift are known together or both null.
    /// </summary>
    public readonly struct CraftAirForces
    {
        /// <summary>The craft's drag without <see cref="Canopies"/>, in kN.</summary>
        public double? DragKn { get; }

        /// <summary>The size of the craft's lift, in kN.</summary>
        public double? LiftKn { get; }

        /// <summary>The canopies the model lists. Empty for a craft with none.</summary>
        public IReadOnlyList<AreaCanopy>? Canopies { get; }

        private CraftAirForces(double? dragKn, double? liftKn, IReadOnlyList<AreaCanopy>? canopies)
        {
            DragKn = dragKn;
            LiftKn = liftKn;
            Canopies = canopies;
        }

        /// <summary>The elected aerodynamics model where it can measure a craft's drag and lift. Null where it cannot, or where none is elected.</summary>
        public static IMeasuredAirForces? Measuring(Kernel kernel)
        {
            try
            {
                return kernel.Query<IAerodynamicsModel>(AerodynamicsCapability.Id) as IMeasuredAirForces;
            }
            catch (InvalidOperationException)
            {
                return null;
            }
        }

        /// <summary>Reads all three from the source that flies the craft.</summary>
        /// <param name="gameDragKn">The drag the game keeps for the craft's parts, in kN, which means nothing while a mod has switched it off.</param>
        /// <param name="gameLiftKn">The lift of the game's own wings and bodies, in kN, on the same terms.</param>
        /// <param name="gameDragApplies">Whether the game's own drag acts on the craft.</param>
        /// <param name="model">The elected model, where it can measure the craft.</param>
        /// <param name="vessel">The craft, as the model takes it.</param>
        public static CraftAirForces Read(double gameDragKn, double gameLiftKn, bool gameDragApplies, IMeasuredAirForces? model, object? vessel)
        {
            if (model == null)
            {
                return gameDragApplies
                    ? Both(gameDragKn, gameLiftKn, Array.Empty<AreaCanopy>())
                    : new CraftAirForces(null, null, null);
            }
            if (!(model.Canopies(vessel) is { } listed))
            {
                return new CraftAirForces(null, null, null);
            }
            var canopies = new List<AreaCanopy>();
            foreach (var canopy in listed)
            {
                canopies.Add(Area(canopy));
            }
            return Both(model.DragForceKn(vessel), model.LiftForceKn(vessel), canopies);
        }

        private static CraftAirForces Both(double? dragKn, double? liftKn, IReadOnlyList<AreaCanopy> canopies)
        {
            var drag = Known(dragKn);
            var lift = Known(liftKn);
            return drag == null || lift == null
                ? new CraftAirForces(null, null, canopies)
                : new CraftAirForces(drag, lift, canopies);
        }

        private static AreaCanopy Area(CraftCanopy canopy) => new AreaCanopy
        {
            State = StateOf(canopy.Stage),
            Armed = canopy.Armed,
            DragCoefficient = Known(canopy.DragCoefficient),
            PartOpenArea = Known(canopy.PartOpenArea),
            FullyOpenArea = Known(canopy.FullyOpenArea),
            AreaNow = Known(canopy.AreaNow),
            PartOpenSeconds = Known(canopy.PartOpenSeconds),
            FullyOpenSeconds = Known(canopy.FullyOpenSeconds),
            SecondsIntoStage = Known(canopy.SecondsIntoStage),
            FullyOpensBelow = Known(canopy.FullyOpensBelow),
            OpensAtPressure = Known(canopy.OpensAtPressure),
            GrowsByDiameter = true,
        };

        private static string? StateOf(CraftCanopyStage? stage)
        {
            switch (stage)
            {
                case CraftCanopyStage.Stowed:
                    return "STOWED";
                case CraftCanopyStage.PartOpen:
                    return "PREDEPLOYED";
                case CraftCanopyStage.Open:
                    return "DEPLOYED";
                case CraftCanopyStage.Cut:
                    return "CUT";
                default:
                    return null;
            }
        }

        private static double? Known(double? value) =>
            value.HasValue && !double.IsNaN(value.Value) && !double.IsInfinity(value.Value) ? value : null;

        /// <summary>The craft's drag with every canopy's pull added, in kN: null when any of it is not known.</summary>
        /// <param name="others">Canopies read apart from the model.</param>
        public double? WholeDragKn(IReadOnlyList<AreaCanopy> others, double density, double speed)
        {
            var known = Canopies ?? Array.Empty<AreaCanopy>();
            return LandingModel.DragWithCanopies(
                LandingModel.DragWithCanopies(DragKn, known, density, speed), others, density, speed);
        }

        /// <summary>What each canopy reports about itself. One of unknown state where the canopies are not known, so a craft that could not be looked through never reads as one with none.</summary>
        public IReadOnlyList<ParachuteReading> Readings()
        {
            var readings = new List<ParachuteReading>();
            if (Canopies == null)
            {
                readings.Add(new ParachuteReading(ParachuteSummary.Unknown, null, null));
                return readings;
            }
            foreach (var canopy in Canopies)
            {
                readings.Add(canopy.Reading());
            }
            return readings;
        }
    }
}
