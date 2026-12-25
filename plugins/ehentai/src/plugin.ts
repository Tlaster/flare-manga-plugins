import { accountCapabilitiesService, authLoginHandlers, sessionChallengeService } from "./auth";
import {
  profileService,
  searchService,
  tabCatalogService,
  timelinePageService,
  timelineService,
} from "./services/discovery";
import { mangaService, postService } from "./services/manga";

defineFlareSocialPlugin({
  login: authLoginHandlers,
  capabilities: {
    timeline: timelineService,
    tabCatalog: tabCatalogService,
    timelinePage: timelinePageService,
    search: searchService,
    profile: profileService,
    manga: mangaService,
    post: postService,
    sessionChallenge: sessionChallengeService,
    accountCapabilities: accountCapabilitiesService,
  },
});
