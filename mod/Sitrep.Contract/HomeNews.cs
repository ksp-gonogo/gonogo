using System.Collections.Generic;

namespace Sitrep.Contract;

/// <summary>
/// One row of a list the home command keeps, with the craft the row is news of.
/// Handed to <see cref="IHomeNews.AsHomeKnows"/>.
/// </summary>
/// <category>Uplink API</category>
public sealed class HomeNewsRow
{
    /// <param name="key">What identifies the row, unique within its list and the same from one call to the next.</param>
    /// <param name="craftId">The craft the row is news of, by <c>Vessel.id</c> GUID string, or null when only the space centre is involved.</param>
    /// <param name="value">The row as the game has it now. Do not change it after handing it over.</param>
    public HomeNewsRow(string key, string? craftId, Dictionary<string, object?> value)
    {
        Key = key;
        CraftId = craftId;
        Value = value;
    }

    /// <summary>What identifies the row, unique within its list and the same from one call to the next.</summary>
    public string Key { get; }

    /// <summary>The craft the row is news of, by <c>Vessel.id</c> GUID string, or null when only the space centre is involved.</summary>
    public string? CraftId { get; }

    /// <summary>
    /// The row as the game has it now. Do not change it after handing it over.
    /// It is kept in the game save while it is held, so it may contain only null,
    /// <c>bool</c>, <c>int</c>, <c>long</c>, <c>double</c>, <c>string</c>,
    /// <c>double[]</c>, <c>List&lt;double&gt;</c>, <c>List&lt;object?&gt;</c> and
    /// <c>Dictionary&lt;string, object?&gt;</c>.
    /// </summary>
    public Dictionary<string, object?> Value { get; }
}

/// <summary>
/// Turns a list the game changes the instant something happens to a craft into
/// the list as the home command knows it. Useful for a channel declared
/// <see cref="ChannelDeclaration.HeldAtHome"/> whose rows a far craft can
/// change, such as crew records, since such a channel has no signal delay of
/// its own at home. The active instance of <see cref="HomeNewsCapability"/>.
///
/// <para>A change is held until word of it could have reached home: one signal
/// delay for a craft with a route when it happened, or home's next word from the
/// craft when it had none. A craft that is recovered, or that home knows is gone,
/// is waited for no longer. A change with no craft behind it shows at
/// once.</para>
///
/// <para>A row already in the list is changed or removed by the craft it named
/// the time before, so a kerbal who dies is news of the craft they were aboard,
/// and one who boards at the launch site shows at once. A new row is news of the
/// craft it names now. The first call for a list in a game takes every row as
/// already known.</para>
///
/// <para>Call every member on the game's thread. Gonogo provides this, so once
/// capabilities are resolved it is present on every install that has it; an
/// Uplink that finds none publishes its rows as they are.</para>
/// <internal>
/// The core registrar is <c>Gonogo.KSP.SpaceCenterUplink</c>, whose crew roster,
/// science archive and mission go through the same ledger.
/// </internal>
/// </summary>
/// <category>Uplink API</category>
public interface IHomeNews : ISitrepProvider
{
    /// <summary>
    /// Takes the whole of one list as the game has it and returns the rows home
    /// knows of. Call it on every capture, whether or not anything changed or
    /// anyone is reading the channel: a change is timed from the call that first
    /// shows it.
    /// </summary>
    /// <param name="listId">The list's own name, such as the Topic it is published on. What is held is saved under it.</param>
    /// <param name="rows">Every row the game has now. A row missing from it has been removed.</param>
    /// <param name="ut">The universal time the rows were read at, in seconds.</param>
    /// <returns>
    /// The rows to publish, which are <paramref name="rows"/> as they are while
    /// signal delay is off. Null while a game is still loading and what was held
    /// is not known yet: publish nothing that time.
    /// </returns>
    IReadOnlyList<Dictionary<string, object?>>? AsHomeKnows(string listId, IReadOnlyList<HomeNewsRow> rows, double ut);

    /// <summary>
    /// The craft a kerbal is aboard now, by <c>Vessel.id</c> GUID string, or null
    /// when they are aboard none. Useful for naming the craft behind a row about a
    /// kerbal.
    /// </summary>
    /// <param name="kerbalName">The kerbal's <c>ProtoCrewMember.name</c>.</param>
    string? CraftAboard(string kerbalName);
}

/// <summary>
/// The capability id an <see cref="IHomeNews"/> is resolved under. Use this
/// constant rather than writing the string: a mismatched id fails silently, as a
/// capability that never resolves.
/// </summary>
/// <category>Uplink API</category>
public static class HomeNewsCapability
{
    /// <summary>The capability id, <c>"homeNews"</c>: resolve an <see cref="IHomeNews"/> under exactly this string.</summary>
    public const string CapabilityId = "homeNews";
}
