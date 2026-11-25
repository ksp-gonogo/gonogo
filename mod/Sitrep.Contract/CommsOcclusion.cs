#if SITREP_CODEGEN
using Reinforced.Typings.Attributes;
#endif
using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// The occlusion geometry one comms backend applies: a pure rule
/// mapping a body to the radius that actually blocks a radio path through it.
/// This is visibility geometry, not delay: it decides whether a body sits
/// between two endpoints.
///
/// <para>Backends genuinely differ here. Stock CommNet shrinks the body before
/// testing, by <c>CommNetParams.occlusionMultiplierVac</c> (0.9) for an
/// airless body and <c>occlusionMultiplierAtm</c> (0.75) for one with an
/// atmosphere, so Kerbin occludes at 450 km against a 600 km rock.
/// RealAntennas tests against the bare radius. For one low Kerbin orbit that
/// is about 11 minutes of predicted blackout, so a consumer reads the elected
/// backend's model (<see cref="ICommsBackend.OcclusionModel"/>) rather than
/// guessing which mod is installed.</para>
///
/// <para>A backend returns a resolved radius, whatever its own rule is: one
/// whose occluder is not a scaled sphere still has a number to give.
/// <see cref="ModelId"/> and <see cref="ModelName"/> travel with the radius,
/// so a predictor that says "reacquire in 11 minutes" can also say which
/// geometry it used.</para>
///
/// <para>Pure: implementations must not read live KSP state. A backend that
/// needs a live read (stock's multipliers come from the game's difficulty
/// settings) does it when building the model, on the main thread, and hands
/// back a model that is thereafter just arithmetic.</para>
/// <internal>
/// A resolved radius rather than the multipliers behind it: multipliers on the
/// wire would push the rule out to every consumer, and each would have to know
/// which of the two to apply (the vac/atm choice is stock's, not a universal
/// one) and what to do when a backend has no multipliers at all.
/// </internal>
/// </summary>
/// <category>Propagation and models</category>
public interface ICommsOcclusionModel
{
    /// <summary>Stable id for this model, e.g. <c>"commnet-scaled-radius"</c>.</summary>
    string ModelId { get; }

    /// <summary>Human-readable name a UI can show, e.g. <c>"Stock CommNet (occlusion multipliers)"</c>.</summary>
    string ModelName { get; }

    /// <summary>
    /// The radius, metres, at which this backend treats the body as blocking a
    /// radio path. <paramref name="hasAtmosphere"/> is the only body property
    /// any backend currently discriminates on; a body's bare radius is
    /// <paramref name="bodyRadiusMeters"/>.
    /// </summary>
    /// <param name="bodyRadiusMeters">The body's own mean radius, in metres.</param>
    /// <param name="hasAtmosphere">Whether the body has an atmosphere.</param>
    /// <returns>The occluding radius, in metres.</returns>
    double OccludingRadiusMeters(double bodyRadiusMeters, bool hasAtmosphere);
}

/// <summary>
/// The occlusion rule both shipped backends use: the body's radius scaled by one multiplier for an airless body and another for
/// one with an atmosphere. Both stock CommNet (0.9 / 0.75) and RealAntennas
/// (1.0 / 1.0, i.e. the bare radius) are instances of it, differing only in
/// the two numbers and in what they call themselves.
///
/// <para>A comms mod with its own multipliers uses this type too. One whose
/// rule is not a scaled sphere implements <see cref="ICommsOcclusionModel"/>
/// directly instead.</para>
/// </summary>
/// <category>Propagation and models</category>
public sealed class ScaledRadiusOcclusionModel : ICommsOcclusionModel
{
    /// <summary>
    /// Builds a model from its identity and its two multipliers. A non-finite
    /// or negative multiplier is replaced by 1.0 (the bare radius), and a null
    /// id or name by the empty string.
    /// </summary>
    /// <param name="modelId">Stable id, e.g. <c>"commnet-scaled-radius"</c>.</param>
    /// <param name="modelName">Human-readable name a UI can show.</param>
    /// <param name="vacuumMultiplier">The factor applied to an airless body's radius.</param>
    /// <param name="atmosphereMultiplier">The factor applied to the radius of a body with an atmosphere.</param>
    public ScaledRadiusOcclusionModel(
        string modelId,
        string modelName,
        double vacuumMultiplier,
        double atmosphereMultiplier)
    {
        ModelId = modelId ?? "";
        ModelName = modelName ?? "";
        VacuumMultiplier = Finite(vacuumMultiplier);
        AtmosphereMultiplier = Finite(atmosphereMultiplier);
    }

    /// <inheritdoc />
    public string ModelId { get; }

    /// <inheritdoc />
    public string ModelName { get; }

    /// <summary>Applied to an airless body (stock: <c>occlusionMultiplierVac</c>).</summary>
    public double VacuumMultiplier { get; }

    /// <summary>Applied to a body with an atmosphere (stock: <c>occlusionMultiplierAtm</c>).</summary>
    public double AtmosphereMultiplier { get; }

    /// <summary>
    /// <paramref name="bodyRadiusMeters"/> times the multiplier for
    /// <paramref name="hasAtmosphere"/>. Returns <c>0</c> (blocks nothing) for
    /// a radius that is non-finite, zero or negative.
    /// </summary>
    /// <param name="bodyRadiusMeters">The body's own mean radius, in metres.</param>
    /// <param name="hasAtmosphere">Whether the body has an atmosphere.</param>
    /// <returns>The occluding radius, in metres.</returns>
    public double OccludingRadiusMeters(double bodyRadiusMeters, bool hasAtmosphere)
    {
        if (double.IsNaN(bodyRadiusMeters) || double.IsInfinity(bodyRadiusMeters) || bodyRadiusMeters <= 0)
        {
            return 0.0;
        }
        return bodyRadiusMeters * (hasAtmosphere ? AtmosphereMultiplier : VacuumMultiplier);
    }

    /// <summary>
    /// A non-finite or negative multiplier becomes 1.0 (the bare radius) rather
    /// than propagating into the resolved radius. A NaN occluding radius poisons
    /// every comparison a predictor makes downstream and would read as "never
    /// occluded"; the bare radius is the conservative substitute, it predicts
    /// the longest blackout and so never promises contact that isn't there.
    /// </summary>
    private static double Finite(double multiplier) =>
        double.IsNaN(multiplier) || double.IsInfinity(multiplier) || multiplier < 0
            ? 1.0
            : multiplier;
}

/// <summary>The built-in occlusion models.</summary>
/// <category>Propagation and models</category>
public static class CommsOcclusionModels
{
    /// <summary><see cref="Unknown"/>'s id, so a consumer can recognise "nobody told me" without string-matching a display name.</summary>
    public const string UnknownModelId = "unknown";

    /// <summary>
    /// The model a consumer gets when no backend is elected: before one is
    /// chosen, or on an install with no comms capability at all. Occludes at the
    /// bare radius, the same conservative choice a bad multiplier falls back to:
    /// the largest occluder any real backend uses, so a predictor built on it
    /// under-promises contact rather than over-promising it.
    /// </summary>
    public static readonly ICommsOcclusionModel Unknown =
        new ScaledRadiusOcclusionModel(UnknownModelId, "Unknown (no comms backend elected)", 1.0, 1.0);
}

/// <summary>
/// One body's occlusion geometry, as the comms model in use resolves it.
/// <see cref="Index"/> matches <c>BodyEntry.Index</c> on <c>trackingStation.bodies</c>
/// (both are <c>CelestialBody.flightGlobalsIndex</c>), so a consumer joins the
/// two without name-matching.
///
/// <para>Both radii ride the wire: <see cref="RadiusMeters"/> is what the rock
/// measures and <see cref="OccludingRadiusMeters"/> is what the backend treats
/// it as. Carrying both keeps the difference visible (and the multiplier
/// derivable) without asking any consumer to apply one.</para>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
public class CommsOcclusionBody
{
    /// <summary>
    /// The body's <c>CelestialBody.flightGlobalsIndex</c>: the join key onto
    /// <c>BodyEntry.Index</c> in <c>trackingStation.bodies</c>.
    /// </summary>
    [SitrepUnit(Units.Id)]
    public int Index { get; set; }

    /// <summary>The body's name, e.g. <c>"Kerbin"</c>; <c>null</c> when unread. Display only: join on <see cref="Index"/>.</summary>
    [SitrepUnit(Units.Text)]
    public string? Name { get; set; }

    /// <summary>
    /// The body's own mean radius (<c>CelestialBody.Radius</c>). <c>0</c> when
    /// the radius has not been read yet, and then
    /// <see cref="OccludingRadiusMeters"/> is <c>0</c> too: the body blocks
    /// nothing.
    /// </summary>
    [SitrepUnit(Units.Metres)]
    public double RadiusMeters { get; set; }

    /// <summary>
    /// Whether the body has an atmosphere, which selects the multiplier a
    /// scaled-radius model applies. <c>false</c> when unread.
    /// </summary>
    [SitrepUnit(Units.Flag)]
    public bool HasAtmosphere { get; set; }

    /// <summary>What the comms model in use treats as blocking a radio path through this body.</summary>
    [SitrepUnit(Units.Metres)]
    public double OccludingRadiusMeters { get; set; }
}

/// <summary>
/// The model of which bodies block a radio path, named, with its rule already
/// applied to every celestial body the game knows about: each body's blocking
/// radius. Always present, and read from the comms mod in force.
///
/// <para>Not delayed by signal delay: it is not an observation of the vessel
/// but the solar system's geometry and the rule the comms model in use applies
/// to it.</para>
///
/// <para>Also carries <see cref="CommsOcclusion.SignalSpeedMetersPerSecond"/>, the game-wide speed
/// signals travel at, which a prediction needs to turn a route's length into a delay.</para>
///
/// <para>Effectively static within a session: the body set does not change and
/// the multipliers and the signal speed change only if the player edits the difficulty settings. An
/// unchanged declaration is not re-sent, so the channel costs a keyframe and
/// nothing else.</para>
/// <internal>
/// Built by <c>Sitrep.Host.Comms.CommsOcclusionBuilder</c>, which republishes
/// the same instance while the declaration holds so the emitter's
/// reference-equality change-gate suppresses it. True-now because delaying it
/// would have a predictor compute tomorrow's blackout from yesterday's model.
/// </internal>
/// </summary>
/// <category>Comms</category>
[SitrepContract]
#if SITREP_CODEGEN
[TsInterface]
#endif
[SitrepTopic("comms.occlusion", DisplayName = "Signal occlusion")]
public class CommsOcclusion
{
    /// <summary>The id of the occlusion model in use; <c>"unknown"</c> when no comms model is in use.</summary>
    [SitrepUnit(Units.Id)]
    public string ModelId { get; set; } = "";

    /// <summary>The occlusion model's display name, so a UI can say which geometry is in play.</summary>
    [SitrepUnit(Units.Text)]
    public string ModelName { get; set; } = "";

    /// <summary>
    /// The speed signals travel at under the game's delay setting, in metres per
    /// second: the speed of light scaled by the setting. <c>null</c> when signal
    /// delay is switched off, which is a signal that is not delayed and not a
    /// speed that is unknown. One-way delay over a distance is that distance
    /// divided by this. Useful for predicting the delay along a route that has
    /// not been taken yet.
    /// </summary>
    [SitrepUnit(Units.MetresPerSecond)]
    public double? SignalSpeedMetersPerSecond { get; set; }

    /// <summary>Every known celestial body, with the model applied. Empty before the game has populated a body list, never null.</summary>
    public IReadOnlyList<CommsOcclusionBody> Bodies { get; set; } = new List<CommsOcclusionBody>();
}
