using System.Collections.Generic;

namespace Sitrep.Contract
{
    /// <summary>
    /// An aerodynamics model that can say what drag and lift a craft has at this
    /// moment, and which parachutes pull on it outside that drag. Useful where a
    /// model replaces the game's own aerodynamics, since the drag and lift the
    /// game keeps for each part are then not the ones the craft feels. Used by
    /// <c>vessel.landing</c>, whose descent speeds and parachute state are worked
    /// out from all three answers.
    ///
    /// <para><b>A companion to <see cref="IAerodynamicsModel"/>.</b> The provider
    /// elected for the <c>aerodynamics</c> capability implements both. While the
    /// game's own drag is switched off and the elected provider is not one of
    /// these, the craft's drag, lift and parachutes are not known, and
    /// <c>vessel.landing</c> publishes no descent speed.</para>
    ///
    /// <para><b>Called on the main thread</b>, once per reading of the craft. An
    /// answer that cannot be read is <c>null</c>, never zero, an empty list or an
    /// exception.</para>
    /// </summary>
    /// <category>Host and Kernel</category>
    public interface IMeasuredAirForces
    {
        /// <summary>
        /// The craft's whole drag now, in kN, without the pull of any canopy that
        /// <see cref="Canopies"/> lists. <c>null</c> when it could not be read.
        /// </summary>
        /// <param name="vessel">The craft: the game's own <c>Vessel</c>.</param>
        double? DragForceKn(object? vessel);

        /// <summary>
        /// The size of the craft's lift now, in kN: the force of the air across
        /// its path, never negative whichever way it points. Zero for a craft that
        /// makes none, and <c>null</c> when it could not be read. The descent
        /// speeds are worked out from the drag and the lift together, so with
        /// this <c>null</c> <c>vessel.landing</c> publishes none.
        /// </summary>
        /// <param name="vessel">The craft: the game's own <c>Vessel</c>.</param>
        double? LiftForceKn(object? vessel);

        /// <summary>
        /// Every parachute on the craft whose pull is not in
        /// <see cref="DragForceKn"/>, packed and cut ones included. Empty for a
        /// craft with none, and <c>null</c> when the craft could not be looked
        /// through. A parachute that is there and could not be read is listed with
        /// <c>null</c> values, never left out.
        /// </summary>
        /// <param name="vessel">The craft: the game's own <c>Vessel</c>.</param>
        IReadOnlyList<CraftCanopy>? Canopies(object? vessel);
    }

    /// <summary>How far a <see cref="CraftCanopy"/> has opened.</summary>
    /// <category>Host and Kernel</category>
    public enum CraftCanopyStage
    {
        /// <summary>Packed, whether or not it has been staged.</summary>
        Stowed,

        /// <summary>Out as a streamer, or on its way to being one.</summary>
        PartOpen,

        /// <summary>Told to open fully: fully open, or still growing towards it.</summary>
        Open,

        /// <summary>Cut away.</summary>
        Cut,
    }

    /// <summary>
    /// One parachute that pulls on the craft by its own area: half the air
    /// density, times the speed squared, times <see cref="DragCoefficient"/>,
    /// times its area. It opens as a streamer first and then fully, and its
    /// diameter grows evenly through each of the two. Listed by
    /// <see cref="IMeasuredAirForces.Canopies"/>. Every value is <c>null</c> where
    /// it could not be read.
    /// </summary>
    /// <category>Host and Kernel</category>
    public sealed class CraftCanopy
    {
        /// <summary>How far it has opened.</summary>
        public CraftCanopyStage? Stage { get; set; }

        /// <summary>Whether a packed canopy has been staged and is waiting for the air and the height it opens in.</summary>
        public bool? Armed { get; set; }

        /// <summary>Its drag coefficient, on its open area.</summary>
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

        /// <summary>How long it has been in its present stage, in seconds.</summary>
        public double? SecondsIntoStage { get; set; }

        /// <summary>The height above the ground, in metres, below which it opens fully.</summary>
        public double? FullyOpensBelow { get; set; }

        /// <summary>The least air pressure it leaves its pack in, in atmospheres.</summary>
        public double? OpensAtPressure { get; set; }
    }
}
