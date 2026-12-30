using System.Collections.Generic;
using Sitrep.Contract;

namespace Gonogo.KSP
{
    /// <summary>
    /// The <c>"homeNews"</c> capability's active instance: the published face of
    /// <see cref="HomeNewsFeed"/>, registered as the capability's Vanilla factory
    /// by <see cref="SpaceCenterUplink.DeclareCapabilities"/>.
    /// </summary>
    public sealed class HomeNewsBackend : IHomeNews
    {
        public string ProviderId => "gonogo-home-news";

        public IReadOnlyList<Dictionary<string, object?>>? AsHomeKnows(string listId, IReadOnlyList<HomeNewsRow> rows, double ut) =>
            HomeNewsFeed.List(listId, rows, ut);

        public string? CraftAboard(string kerbalName) => HomeNewsFeed.CraftAboard(kerbalName);
    }
}
