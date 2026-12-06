/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  DifficultyLevel,
  EducationClassOption,
  LivingHousingV2Option,
  LivingSituationOption,
  Part5ConcernId,
  RecentEducationOption,
  SurveyProfile,
  TeacherLevelOption,
  WorkExperienceLevelOption,
  WorkFieldOption,
  WorkStatusOption,
} from '../types/opic';

export const SURVEY_HEADING = 'Khảo sát thông tin cơ bản';
export const SURVEY_DESCRIPTION =
  'Trả lời chính xác nhất có thể. Bài test dựa trên câu trả lời của bạn.';

// ---------------------------------------------------------------------------
// PART 1/5: Lĩnh vực công việc
// ---------------------------------------------------------------------------
export const PART1_MAIN_QUESTION = 'Lĩnh vực công việc của bạn là gì?';
export const PART1_WORK_FIELD_OPTIONS: ReadonlyArray<{
  id: WorkFieldOption;
  label: string;
}> = [
  { id: 'business_company', label: 'Doanh nghiệp / Công ty' },
  { id: 'home_business', label: 'Kinh doanh tại nhà' },
  { id: 'teacher_educator', label: 'Giáo viên / Nhà giáo dục' },
  { id: 'no_work_experience', label: 'Chưa có kinh nghiệm làm việc' },
];

export const PART1_TEACHER_LEVEL_QUESTION = 'Bạn dạy cấp nào?';
export const PART1_TEACHER_LEVEL_OPTIONS: ReadonlyArray<{
  id: TeacherLevelOption;
  label: string;
}> = [
  { id: 'higher_ed', label: 'Giáo dục đại học / Đại học' },
  { id: 'k12', label: 'Trung học / Tiểu học' },
  { id: 'continuing_ed', label: 'Giáo dục thường xuyên' },
];

export const PART1_CURRENTLY_WORKING_QUESTION = 'Bạn có đang đi làm không?';
export const PART1_CURRENTLY_WORKING_OPTIONS: ReadonlyArray<{
  value: boolean;
  label: string;
}> = [
  { value: true, label: 'Có' },
  { value: false, label: 'Không' },
];

export const PART1_WORK_EXPERIENCE_QUESTION =
  'Kinh nghiệm làm việc của bạn được mô tả thế nào?';
export const PART1_WORK_EXPERIENCE_OPTIONS: ReadonlyArray<{
  id: WorkExperienceLevelOption;
  label: string;
}> = [
  {
    id: 'first_under_2m',
    label: 'Đây là công việc đầu tiên của tôi - dưới 2 tháng',
  },
  {
    id: 'first_over_2m',
    label: 'Đây là công việc đầu tiên của tôi - hơn 2 tháng',
  },
  {
    id: 'experienced',
    label: 'Không phải công việc đầu tiên - nhiều kinh nghiệm hơn',
  },
];

export const PART1_MANAGER_QUESTION = 'Bạn có phải quản lý/giám sát người khác không?';
export const PART1_MANAGER_OPTIONS: ReadonlyArray<{
  value: boolean;
  label: string;
}> = [
  { value: true, label: 'Có' },
  { value: false, label: 'Không' },
];

// ---------------------------------------------------------------------------
// PART 2/5: Học tập
// ---------------------------------------------------------------------------
export const PART2_MAIN_QUESTION = 'Bạn có đang đi học không?';
export const PART2_STUDENT_OPTIONS: ReadonlyArray<{
  value: boolean;
  label: string;
}> = [
  { value: true, label: 'Có, toàn thời hoặc bán thời' },
  { value: false, label: 'Không' },
];

export const PART2_CURRENT_CLASS_QUESTION =
  'Các lớp bạn đang học được mô tả thế nào?';
export const PART2_CURRENT_CLASS_OPTIONS: ReadonlyArray<{
  id: EducationClassOption;
  label: string;
}> = [
  { id: 'college_degree', label: 'Cao đẳng/Đại học để lấy bằng' },
  {
    id: 'continuing_skill',
    label: 'Giáo dục thường xuyên để nâng kỹ năng nghề nghiệp',
  },
  { id: 'language_class', label: 'Lớp học ngoại ngữ' },
];

export const PART2_RECENT_EDU_QUESTION = 'Trình độ học vấn gần nhất của bạn?';
export const PART2_RECENT_EDU_OPTIONS: ReadonlyArray<{
  id: RecentEducationOption;
  label: string;
}> = [
  { id: 'college_degree', label: 'Cao đẳng/Đại học để lấy bằng' },
  {
    id: 'continuing_skill',
    label: 'Giáo dục thường xuyên để nâng kỹ năng nghề nghiệp',
  },
  { id: 'language_class', label: 'Lớp học ngoại ngữ' },
  {
    id: 'over_5_years_ago',
    label: 'Đã hơn 5 năm kể từ lần cuối tôi học lớp',
  },
];

// ---------------------------------------------------------------------------
// PART 3/5: Nơi ở
// ---------------------------------------------------------------------------
export const PART3_MAIN_QUESTION = 'Bạn sống ở đâu?';
export const PART3_LIVING_OPTIONS: ReadonlyArray<{
  id: LivingHousingV2Option;
  label: string;
}> = [
  {
    id: 'alone_house_apt',
    label: 'Tôi sống một mình trong nhà hoặc căn hộ.',
  },
  {
    id: 'non_family_house_apt',
    label: 'Tôi sống với người không phải gia đình trong nhà/căn hộ.',
  },
  {
    id: 'family_house_apt',
    label: 'Tôi sống với người thân trong nhà/căn hộ.',
  },
  {
    id: 'school_dorm',
    label: 'Tôi sống trong ký túc xá trường.',
  },
  {
    id: 'military_barracks',
    label: 'Tôi sống trong doanh trại quân đội.',
  },
];

// ---------------------------------------------------------------------------
// PART 4/5: 4 groups (19 + 15 + 32 + 5 = 71 stable IDs)
// ---------------------------------------------------------------------------
export const PART4_INSTRUCTION =
  'Chọn ít nhất 6 lựa chọn trên các mục bên dưới.';
export const PART4_MIN_TOTAL = 6;
export const PART4_NONE_SPORT_ID = 'sport_none' as const;

export interface Part4OptionDef {
  id: string;
  label: string;
  group: 'activities' | 'hobbies' | 'sports' | 'travel';
  mappedTopics: string[];
  keywords: string[];
  involvesChildren?: boolean;
  involvesActiveSport?: boolean;
}

export const PART4_ACTIVITIES_QUESTION = 'Bạn thường làm hoạt động gì?';
export const PART4_ACTIVITIES_OPTIONS: ReadonlyArray<Part4OptionDef> = [
  { id: 'act_movies', label: 'Đi xem phim', group: 'activities', mappedTopics: ['MOVIES', 'CELEBRITIES/FAMOUS PEOPLE', 'Movies & Cinema'], keywords: ['movie', 'cinema', 'film', 'theater'] },
  { id: 'act_club', label: 'Đi club/vũ trường', group: 'activities', mappedTopics: ['MUSIC', 'GATHERINGS', 'Nightlife & Clubs'], keywords: ['club', 'nightclub', 'lounge', 'nightlife'] },
  { id: 'act_theater', label: 'Đi xem kịch', group: 'activities', mappedTopics: ['MOVIES', 'CELEBRITIES/FAMOUS PEOPLE', 'Theater & Performing Arts'], keywords: ['theater', 'play', 'stage', 'drama'] },
  { id: 'act_concert', label: 'Đi xem hòa nhạc', group: 'activities', mappedTopics: ['MUSIC', 'CELEBRITIES/FAMOUS PEOPLE', 'Concerts & Live Music'], keywords: ['concert', 'live music', 'performance', 'band'] },
  { id: 'act_museum', label: 'Đi bảo tàng', group: 'activities', mappedTopics: ['GEOGRAPHY', 'HOLIDAY', 'Museums & Exhibitions'], keywords: ['museum', 'exhibition', 'gallery'] },
  { id: 'act_park', label: 'Đi công viên', group: 'activities', mappedTopics: ['PARKS', 'WEATHER', 'Parks & Outdoor Walking'], keywords: ['park', 'walk', 'outdoor'] },
  { id: 'act_tv', label: 'Xem TV', group: 'activities', mappedTopics: ['MOVIES', 'CELEBRITIES/FAMOUS PEOPLE', 'Television & Streaming'], keywords: ['tv', 'television', 'show', 'series'] },
  { id: 'act_camping', label: 'Đi cắm trại', group: 'activities', mappedTopics: ['DOMESTIC TRIPS', 'WEATHER', 'Camping & Outdoor Trips'], keywords: ['camp', 'tent', 'campsite'] },
  { id: 'act_beach', label: 'Đi biển', group: 'activities', mappedTopics: ['BEACH', 'WEATHER', 'Beach & Coastal Trips'], keywords: ['beach', 'coast', 'ocean', 'seaside'] },
  { id: 'act_watch_pro_sports', label: 'Xem thể thao chuyên nghiệp', group: 'activities', mappedTopics: ['CELEBRITIES/FAMOUS PEOPLE', 'GATHERINGS', 'Spectator Sports'], keywords: ['watch', 'match', 'stadium', 'broadcast', 'fan'] },
  { id: 'act_watch_kids_sports', label: 'Xem con thi đấu thể thao', group: 'activities', mappedTopics: ['PARKS', 'GATHERINGS', 'Youth Sports & Family Events'], keywords: ['child', 'children', 'youth', 'school match'], involvesChildren: true },
  { id: 'act_coach_sports', label: 'Huấn luyện thể thao', group: 'activities', mappedTopics: ['HEALTH', 'WALKING', 'Sports Coaching & Teamwork'], keywords: ['coach', 'training', 'team', 'practice'], involvesActiveSport: true },
  { id: 'act_game_solo', label: 'Chơi game một mình (bài, video game...)', group: 'activities', mappedTopics: ['PHONES', 'INTERNET', 'TECHNOLOGY', 'Video Games & Solo Gaming'], keywords: ['video game', 'solo', 'game'] },
  { id: 'act_game_adults', label: 'Chơi game với người lớn (bài, bi-a, board game...)', group: 'activities', mappedTopics: ['GATHERINGS', 'COFFEE SHOPS', 'Board Games & Social Games'], keywords: ['board game', 'card', 'billiards', 'friends'] },
  { id: 'act_game_kids', label: 'Chơi game với trẻ (bài, board game...)', group: 'activities', mappedTopics: ['HOLIDAY', 'GATHERINGS', 'Family Games & Kids Activities'], keywords: ['kids', 'children', 'family game'], involvesChildren: true },
  { id: 'act_homework_kids', label: 'Giúp con làm bài tập', group: 'activities', mappedTopics: ['TECHNOLOGY', 'INTERNET', 'Helping Children Study'], keywords: ['homework', 'study', 'child'], involvesChildren: true },
  { id: 'act_home_repair', label: 'Làm đồ sửa nhà', group: 'activities', mappedTopics: ['FURNITURE', 'HOUSING', 'Home Improvement & Repairs'], keywords: ['repair', 'fix', 'tool', 'diy'] },
  { id: 'act_car_care', label: 'Bảo dưỡng xe', group: 'activities', mappedTopics: ['TRANSPORTATION', 'Car Maintenance & Driving'], keywords: ['car', 'vehicle', 'maintenance', 'service'] },
  { id: 'act_shopping', label: 'Đi mua sắm', group: 'activities', mappedTopics: ['Fashion', 'FOOD', 'COFFEE SHOPS', 'Shopping & Malls'], keywords: ['shop', 'mall', 'store'] },
];

export const PART4_HOBBIES_QUESTION = 'Sở thích hoặc thú vui của bạn là gì?';
export const PART4_HOBBIES_OPTIONS: ReadonlyArray<Part4OptionDef> = [
  { id: 'hob_read_kids', label: 'Đọc cho trẻ nghe', group: 'hobbies', mappedTopics: ['HOLIDAY', 'GATHERINGS', 'Reading with Children'], keywords: ['story', 'bedtime', 'child', 'picture book'], involvesChildren: true },
  { id: 'hob_listen_music', label: 'Nghe nhạc', group: 'hobbies', mappedTopics: ['MUSIC', 'PHONES', 'Music & Listening Habits'], keywords: ['music', 'song', 'playlist', 'listen'] },
  { id: 'hob_instrument', label: 'Chơi nhạc cụ', group: 'hobbies', mappedTopics: ['MUSIC', 'Playing Musical Instruments'], keywords: ['instrument', 'guitar', 'piano', 'practice'] },
  { id: 'hob_sing_solo', label: 'Hát một mình', group: 'hobbies', mappedTopics: ['MUSIC', 'Singing & Vocal Practice'], keywords: ['sing', 'karaoke', 'voice'] },
  { id: 'hob_sing_group', label: 'Hát nhóm', group: 'hobbies', mappedTopics: ['MUSIC', 'GATHERINGS', 'Group Singing & Choir'], keywords: ['choir', 'group', 'sing', 'rehearsal'] },
  { id: 'hob_learn_dance', label: 'Học nhảy', group: 'hobbies', mappedTopics: ['MUSIC', 'HEALTH', 'Dance Classes & Practice'], keywords: ['dance class', 'instructor', 'choreography'] },
  { id: 'hob_go_dancing', label: 'Đi nhảy', group: 'hobbies', mappedTopics: ['MUSIC', 'GATHERINGS', 'Social Dancing & Events'], keywords: ['dancing', 'partner', 'dance floor', 'party'] },
  { id: 'hob_creative_writing', label: 'Viết sáng tạo (thư, truyện ngắn, thơ)', group: 'hobbies', mappedTopics: ['INTERNET', 'COFFEE SHOPS', 'Creative Writing'], keywords: ['writing', 'poem', 'story', 'journal'] },
  { id: 'hob_drawing_painting', label: 'Vẽ, hội họa', group: 'hobbies', mappedTopics: ['Fashion', 'HOUSING', 'Drawing & Painting'], keywords: ['draw', 'paint', 'sketch', 'art'] },
  { id: 'hob_sewing', label: 'May, thêu', group: 'hobbies', mappedTopics: ['Fashion', 'Hobbies & Crafts'], keywords: ['sew', 'embroidery', 'fabric', 'craft'] },
  { id: 'hob_knitting', label: 'Đan, móc', group: 'hobbies', mappedTopics: ['Fashion', 'WEATHER', 'Knitting & Yarn Crafts'], keywords: ['knit', 'crochet', 'yarn'] },
  { id: 'hob_cooking', label: 'Nấu ăn', group: 'hobbies', mappedTopics: ['FOOD', 'RESTAURANTS', 'Cooking & Food Preparation'], keywords: ['cook', 'recipe', 'kitchen', 'meal'] },
  { id: 'hob_gardening', label: 'Làm vườn', group: 'hobbies', mappedTopics: ['HOUSING', 'PARKS', 'Gardening & Plants'], keywords: ['garden', 'plant', 'flower', 'soil'] },
  { id: 'hob_pets', label: 'Nuôi thú cưng', group: 'hobbies', mappedTopics: ['PARKS', 'HOUSING', 'Pets & Animals'], keywords: ['pet', 'dog', 'cat', 'animal'] },
  { id: 'hob_news', label: 'Đọc hoặc nghe tin tức', group: 'hobbies', mappedTopics: ['INTERNET', 'PHONES', 'TECHNOLOGY', 'News & Current Media'], keywords: ['news', 'article', 'podcast', 'newspaper'] },
];

export const PART4_SPORTS_QUESTION =
  'Bạn tham gia môn thể thao hoặc hoạt động thể chất nào?';
export const PART4_SPORTS_OPTIONS: ReadonlyArray<Part4OptionDef> = [
  { id: 'sport_basketball', label: 'Chơi bóng rổ', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Basketball & Court Sports'], keywords: ['basketball', 'court', 'shoot'], involvesActiveSport: true },
  { id: 'sport_baseball', label: 'Chơi bóng chày/softball', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Soccer & Field Sports'], keywords: ['baseball', 'softball', 'bat', 'field'], involvesActiveSport: true },
  { id: 'sport_soccer', label: 'Chơi bóng đá kiểu soccer', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Soccer & Field Sports'], keywords: ['soccer', 'football', 'pitch', 'goal'], involvesActiveSport: true },
  { id: 'sport_american_football', label: 'Chơi bóng bầu dục Mỹ', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Soccer & Field Sports'], keywords: ['american football', 'tackle', 'field'], involvesActiveSport: true },
  { id: 'sport_rugby', label: 'Chơi rugby', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Soccer & Field Sports'], keywords: ['rugby', 'scrum', 'field'], involvesActiveSport: true },
  { id: 'sport_ice_hockey', label: 'Chơi khúc côn cầu trên băng', group: 'sports', mappedTopics: ['HEALTH', 'Ice & Snow Sports'], keywords: ['ice hockey', 'rink', 'skate'], involvesActiveSport: true },
  { id: 'sport_field_hockey', label: 'Chơi hockey trên cỏ', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Soccer & Field Sports'], keywords: ['field hockey', 'stick', 'field'], involvesActiveSport: true },
  { id: 'sport_cricket', label: 'Chơi cricket', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Soccer & Field Sports'], keywords: ['cricket', 'wicket', 'match'], involvesActiveSport: true },
  { id: 'sport_golf', label: 'Chơi golf', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Golf & Greens'], keywords: ['golf', 'course', 'club', 'swing'], involvesActiveSport: true },
  { id: 'sport_volleyball', label: 'Chơi bóng chuyền', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Basketball & Court Sports'], keywords: ['volleyball', 'net', 'court'], involvesActiveSport: true },
  { id: 'sport_tennis', label: 'Chơi tennis', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Racket Sports'], keywords: ['tennis', 'racket', 'court', 'serve'], involvesActiveSport: true },
  { id: 'sport_badminton', label: 'Chơi cầu lông', group: 'sports', mappedTopics: ['PARKS', 'HEALTH', 'Racket Sports'], keywords: ['badminton', 'shuttlecock', 'racket'], involvesActiveSport: true },
  { id: 'sport_table_tennis', label: 'Chơi bóng bàn', group: 'sports', mappedTopics: ['HEALTH', 'Racket Sports'], keywords: ['table tennis', 'ping-pong', 'paddle'], involvesActiveSport: true },
  { id: 'sport_swimming', label: 'Bơi', group: 'sports', mappedTopics: ['BEACH', 'HEALTH', 'Swimming & Water Sports'], keywords: ['swim', 'pool', 'lap'], involvesActiveSport: true },
  { id: 'sport_cycling', label: 'Đi xe đạp', group: 'sports', mappedTopics: ['PARKS', 'TRANSPORTATION', 'Cycling & Bike Rides'], keywords: ['bicycle', 'bike', 'cycling', 'helmet'], involvesActiveSport: true },
  { id: 'sport_motorcycling', label: 'Đi mô tô', group: 'sports', mappedTopics: ['TRANSPORTATION', 'Motorcycling & Road Rides'], keywords: ['motorcycle', 'motorbike', 'ride'], involvesActiveSport: true },
  { id: 'sport_snorkeling', label: 'Lặn/snorkel', group: 'sports', mappedTopics: ['BEACH', 'OVERSEAS TRIPS', 'Swimming & Water Sports'], keywords: ['snorkel', 'diving', 'underwater'], involvesActiveSport: true },
  { id: 'sport_skiing', label: 'Trượt tuyết/ván tuyết', group: 'sports', mappedTopics: ['WEATHER', 'DOMESTIC TRIPS', 'Ice & Snow Sports'], keywords: ['ski', 'snowboard', 'mountain', 'snow'], involvesActiveSport: true },
  { id: 'sport_water_skiing', label: 'Lướt ván nước', group: 'sports', mappedTopics: ['BEACH', 'Swimming & Water Sports'], keywords: ['water ski', 'lake', 'boat'], involvesActiveSport: true },
  { id: 'sport_ice_skating', label: 'Trượt băng', group: 'sports', mappedTopics: ['WEATHER', 'Ice & Snow Sports'], keywords: ['ice skating', 'rink', 'blades'], involvesActiveSport: true },
  { id: 'sport_roller_skating', label: 'Trượt patin', group: 'sports', mappedTopics: ['PARKS', 'Roller Skating'], keywords: ['roller skating', 'skates', 'pavement'], involvesActiveSport: true },
  { id: 'sport_horseback', label: 'Cưỡi ngựa', group: 'sports', mappedTopics: ['PARKS', 'Horseback Riding'], keywords: ['horseback', 'horse', 'stable'], involvesActiveSport: true },
  { id: 'sport_jogging', label: 'Chạy bộ nhẹ', group: 'sports', mappedTopics: ['WALKING', 'PARKS', 'HEALTH', 'Walking & Jogging'], keywords: ['jog', 'jogging', 'pace', 'running shoes'], involvesActiveSport: true },
  { id: 'sport_walking', label: 'Đi bộ', group: 'sports', mappedTopics: ['WALKING', 'PARKS', 'HEALTH', 'Walking & Jogging'], keywords: ['walk', 'walking', 'neighborhood', 'steps'], involvesActiveSport: true },
  { id: 'sport_martial_arts', label: 'Võ thuật', group: 'sports', mappedTopics: ['HEALTH', 'Martial Arts'], keywords: ['martial arts', 'karate', 'taekwondo', 'dojo'], involvesActiveSport: true },
  { id: 'sport_yoga', label: 'Yoga', group: 'sports', mappedTopics: ['HEALTH', 'Yoga & Mindfulness'], keywords: ['yoga', 'mat', 'stretching', 'breathing'], involvesActiveSport: true },
  { id: 'sport_hiking', label: 'Leo núi/đi bộ đường dài', group: 'sports', mappedTopics: ['WALKING', 'PARKS', 'GEOGRAPHY', 'Hiking & Mountain Trails'], keywords: ['hike', 'hiking', 'trail', 'mountain'], involvesActiveSport: true },
  { id: 'sport_fishing', label: 'Câu cá', group: 'sports', mappedTopics: ['BEACH', 'DOMESTIC TRIPS', 'Fishing & Waterside Trips'], keywords: ['fish', 'fishing', 'rod', 'river'], involvesActiveSport: true },
  { id: 'sport_boating', label: 'Chèo thuyền', group: 'sports', mappedTopics: ['BEACH', 'PARKS', 'Swimming & Water Sports'], keywords: ['row', 'kayak', 'boat', 'paddle'], involvesActiveSport: true },
  { id: 'sport_gym', label: 'Đến phòng gym', group: 'sports', mappedTopics: ['HEALTH', 'FOOD', 'Exercise & Fitness'], keywords: ['gym', 'weights', 'treadmill', 'fitness'], involvesActiveSport: true },
  { id: 'sport_exercise', label: 'Tập thể dục', group: 'sports', mappedTopics: ['HEALTH', 'WALKING', 'Exercise & Fitness'], keywords: ['exercise', 'workout', 'fitness'], involvesActiveSport: true },
  { id: PART4_NONE_SPORT_ID, label: 'Không tham gia thể thao hay hoạt động thể chất', group: 'sports', mappedTopics: [], keywords: [], involvesActiveSport: false },
];

export const PART4_TRAVEL_QUESTION = 'Bạn đi nghỉ hoặc du lịch kiểu gì?';
export const PART4_TRAVEL_OPTIONS: ReadonlyArray<Part4OptionDef> = [
  { id: 'travel_dom_biz', label: 'Công tác trong nước', group: 'travel', mappedTopics: ['DOMESTIC TRIPS', 'TRANSPORTATION', 'Domestic Business Travel'], keywords: ['business trip', 'domestic', 'work travel'] },
  { id: 'travel_intl_biz', label: 'Công tác quốc tế', group: 'travel', mappedTopics: ['OVERSEAS TRIPS', 'ID Card', 'International Business Travel'], keywords: ['overseas', 'international', 'conference', 'flight'] },
  { id: 'travel_stay_home', label: 'Nghỉ ở nhà', group: 'travel', mappedTopics: ['VACATIONS AT HOME', 'HOUSING', 'Staycation & Holidays at Home'], keywords: ['stay at home', 'staycation', 'rest', 'vacation at home'] },
  { id: 'travel_dom_leisure', label: 'Du lịch trong nước', group: 'travel', mappedTopics: ['DOMESTIC TRIPS', 'GEOGRAPHY', 'Travel & Vacations'], keywords: ['domestic', 'vacation', 'city', 'trip'] },
  { id: 'travel_intl_leisure', label: 'Du lịch quốc tế', group: 'travel', mappedTopics: ['OVERSEAS TRIPS', 'GEOGRAPHY', 'ID Card', 'International Travel'], keywords: ['abroad', 'foreign country', 'passport', 'international trip'] },
];

export const PART4_GROUPS = [
  { id: 'activities' as const, question: PART4_ACTIVITIES_QUESTION, options: PART4_ACTIVITIES_OPTIONS },
  { id: 'hobbies' as const, question: PART4_HOBBIES_QUESTION, options: PART4_HOBBIES_OPTIONS },
  { id: 'sports' as const, question: PART4_SPORTS_QUESTION, options: PART4_SPORTS_OPTIONS },
  { id: 'travel' as const, question: PART4_TRAVEL_QUESTION, options: PART4_TRAVEL_OPTIONS },
];

export const ALL_PART4_OPTIONS_BY_ID: ReadonlyMap<string, Part4OptionDef> = new Map(
  [
    ...PART4_ACTIVITIES_OPTIONS,
    ...PART4_HOBBIES_OPTIONS,
    ...PART4_SPORTS_OPTIONS,
    ...PART4_TRAVEL_OPTIONS,
  ].map((o) => [o.id, o])
);

// ---------------------------------------------------------------------------
// PART 5/5: 3 chủ đề quan tâm (exact 3)
// ---------------------------------------------------------------------------
export const PART5_MAIN_QUESTION = 'Chọn 3 chủ đề bạn quan tâm';
export const PART5_CONCERN_OPTIONS: ReadonlyArray<{
  id: Part5ConcernId;
  label: string;
}> = [
  { id: 'environment', label: 'Môi trường' },
  { id: 'human_rights', label: 'Nhân quyền' },
  { id: 'global_workplace', label: 'Môi trường làm việc toàn cầu' },
  { id: 'society_culture', label: 'Văn hóa xã hội' },
  { id: 'communication', label: 'Giao tiếp' },
];

// ---------------------------------------------------------------------------
// DIFFICULTY 1-6 (Exact verbatim descriptions from survey-reference)
// ---------------------------------------------------------------------------
export const DIFFICULTY_LEVELS: ReadonlyArray<{
  level: DifficultyLevel;
  label: 'NM' | 'NH' | 'IL' | 'IM' | 'IH' | 'AL';
  title: string;
  tierLabel: string;
  description: string;
  summary: string;
}> = [
  {
    level: 1,
    label: 'NM',
    title: 'Mức 1 — NM',
    tierLabel: 'NM',
    description: 'Tôi nói được trong 10 từ trở xuống.',
    summary: 'Tôi nói được trong 10 từ trở xuống.',
  },
  {
    level: 2,
    label: 'NH',
    title: 'Mức 2 — NH',
    tierLabel: 'NH',
    description:
      'Tôi đặt tên được đồ vật cơ bản, màu sắc, ngày trong tuần, thức ăn, quần áo, số... Tôi chưa tạo được câu hoàn chỉnh hay hỏi đơn giản.',
    summary:
      'Tôi đặt tên được đồ vật cơ bản, màu sắc, ngày trong tuần, thức ăn, quần áo, số... Tôi chưa tạo được câu hoàn chỉnh hay hỏi đơn giản.',
  },
  {
    level: 3,
    label: 'IL',
    title: 'Mức 3 — IL',
    tierLabel: 'IL',
    description:
      'Tôi cung cấp được thông tin cơ bản về bản thân, công việc, người và nơi quen thuộc, thói quen hàng ngày bằng câu đơn giản. Tôi hỏi được một số câu đơn giản.',
    summary:
      'Tôi cung cấp được thông tin cơ bản về bản thân, công việc, người và nơi quen thuộc, thói quen hàng ngày bằng câu đơn giản. Tôi hỏi được một số câu đơn giản.',
  },
  {
    level: 4,
    label: 'IM',
    title: 'Mức 4 — IM',
    tierLabel: 'IM',
    description:
      'Tôi tham gia được hội thoại đơn giản về chủ đề và thói quen quen thuộc. Tôi kể được chuyện đã xảy ra nhưng đôi khi sai ngữ pháp. Tôi xử lý được nhiều tình huống hàng ngày để đạt điều mình cần.',
    summary:
      'Tôi tham gia được hội thoại đơn giản về chủ đề và thói quen quen thuộc. Tôi kể được chuyện đã xảy ra nhưng đôi khi sai ngữ pháp. Tôi xử lý được nhiều tình huống hàng ngày để đạt điều mình cần.',
  },
  {
    level: 5,
    label: 'IH',
    title: 'Mức 5 — IH',
    tierLabel: 'IH',
    description:
      'Tôi tham gia đầy đủ và tự tin mọi hội thoại về nhu cầu, học hành/công việc, sở thích cá nhân và cộng đồng. Tôi nói mạch lạc về điều đã, đang và sẽ xảy ra. Tôi giải thích và triển khai khi cần. Tôi xử lý được tình huống thường ngày kể cả khi có biến cố bất ngờ.',
    summary:
      'Tôi tham gia đầy đủ và tự tin mọi hội thoại về nhu cầu, học hành/công việc, sở thích cá nhân và cộng đồng. Tôi nói mạch lạc về điều đã, đang và sẽ xảy ra. Tôi giải thích và triển khai khi cần. Tôi xử lý được tình huống thường ngày kể cả khi có biến cố bất ngờ.',
  },
  {
    level: 6,
    label: 'AL',
    title: 'Mức 6 — AL',
    tierLabel: 'AL',
    description:
      'Tôi thảo luận được mọi vấn đề trang trọng và thân mật liên quan sở thích cá nhân, chuyên ngành nghề nghiệp. Tôi xử lý trừu tượng, bảo vệ ý kiến và giả thuyết. Tôi triển khai dài và chi tiết hầu hết chủ đề với độ chính xác cao và vốn từ phong phú.',
    summary:
      'Tôi thảo luận được mọi vấn đề trang trọng và thân mật liên quan sở thích cá nhân, chuyên ngành nghề nghiệp. Tôi xử lý trừu tượng, bảo vệ ý kiến và giả thuyết. Tôi triển khai dài và chi tiết hầu hết chủ đề với độ chính xác cao và vốn từ phong phú.',
  },
];

// ---------------------------------------------------------------------------
// LEGACY V1 COMPATIBILITY CONSTANTS (Read-only adapters for old IDB exams)
// ---------------------------------------------------------------------------
export const WORK_STATUS_OPTIONS: Array<{
  id: WorkStatusOption;
  label: string;
  mappedTopics: string[];
}> = [
  { id: 'office_worker', label: 'Nhân viên văn phòng / Công ty', mappedTopics: ['Workplace & Office', 'Appointments & Scheduling'] },
  { id: 'business_owner', label: 'Kinh doanh tự do / Quản lý', mappedTopics: ['Workplace & Office', 'Banking & Financial Habits'] },
  { id: 'freelancer', label: 'Làm việc tự do / Từ xa', mappedTopics: ['Home Business & Remote Work', 'Technology & Smartphones'] },
  { id: 'no_work', label: 'Hiện chưa đi làm', mappedTopics: [] },
];

export const LIVING_SITUATION_OPTIONS: Array<{
  id: LivingSituationOption;
  label: string;
  mappedTopics: string[];
}> = [
  { id: 'with_family', label: 'Sống cùng gia đình', mappedTopics: ['Housing & Home', 'Family & Relatives'] },
  { id: 'alone', label: 'Sống một mình (căn hộ / nhà riêng)', mappedTopics: ['Housing & Home', 'Neighborhood'] },
  { id: 'with_roommates', label: 'Ở ghép cùng bạn bè', mappedTopics: ['Housing & Home', 'Friends & People'] },
  { id: 'dormitory', label: 'Ký túc xá / Nhà trọ sinh viên', mappedTopics: ['Dormitory & Campus Living', 'Neighborhood'] },
];

export const HOBBY_SURVEY_OPTIONS: Array<{
  topic: string;
  labelVi: string;
}> = [
  { topic: 'Music & Listening Habits', labelVi: 'Nghe nhạc' },
  { topic: 'Movies & Cinema', labelVi: 'Xem phim / Rạp chiếu phim' },
  { topic: 'Coffee Shops & Cafes', labelVi: 'Đi quán cà phê' },
  { topic: 'Restaurants & Dining Out', labelVi: 'Ăn uống ngoài hàng' },
  { topic: 'Cooking & Food Preparation', labelVi: 'Nấu ăn tại nhà' },
  { topic: 'Travel & Vacations', labelVi: 'Du lịch & Kỳ nghỉ' },
  { topic: 'Exercise & Fitness', labelVi: 'Tập thể dục / Thể thao' },
  { topic: 'Parks & Outdoor Walking', labelVi: 'Đi dạo công viên' },
  { topic: 'Reading & Books', labelVi: 'Đọc sách' },
  { topic: 'Shopping & Malls', labelVi: 'Mua sắm' },
  { topic: 'Technology & Smartphones', labelVi: 'Công nghệ & Điện thoại' },
  { topic: 'Internet & Social Media', labelVi: 'Internet & Mạng xã hội' },
  { topic: 'Free Time & Weekends', labelVi: 'Thư giãn cuối tuần' },
  { topic: 'Fashion & Clothing', labelVi: 'Thời trang & Quần áo' },
  { topic: 'Pets & Animals', labelVi: 'Nuôi thú cưng' },
  { topic: 'Gardening & Plants', labelVi: 'Trồng cây / Làm vườn' },
  { topic: 'Hobbies & Crafts', labelVi: 'Thủ công & Sở thích sáng tạo' },
  { topic: 'Public Transportation', labelVi: 'Đi lại bằng phương tiện công cộng' },
  { topic: 'Health & Medical Care', labelVi: 'Chăm sóc sức khỏe' },
  { topic: 'Holidays & Celebrations', labelVi: 'Lễ hội & Ngày nghỉ lễ' },
];

// ---------------------------------------------------------------------------
// STRICT V2 VALIDATOR (Shared client + server)
// ---------------------------------------------------------------------------
export type SurveyValidationResult =
  | { ok: true; normalized: SurveyProfile }
  | { ok: false; errorCode: string; error: string };

const VALID_WORK_FIELDS = new Set(PART1_WORK_FIELD_OPTIONS.map((o) => o.id));
const VALID_TEACHER_LEVELS = new Set(PART1_TEACHER_LEVEL_OPTIONS.map((o) => o.id));
const VALID_WORK_EXPS = new Set(PART1_WORK_EXPERIENCE_OPTIONS.map((o) => o.id));
const VALID_CUR_CLASSES = new Set(PART2_CURRENT_CLASS_OPTIONS.map((o) => o.id));
const VALID_RECENT_EDU = new Set(PART2_RECENT_EDU_OPTIONS.map((o) => o.id));
const VALID_LIVING = new Set(PART3_LIVING_OPTIONS.map((o) => o.id));
const VALID_CONCERNS = new Set(PART5_CONCERN_OPTIONS.map((o) => o.id));

const ACTIVITY_IDS = new Set(PART4_ACTIVITIES_OPTIONS.map((o) => o.id));
const HOBBY_IDS = new Set(PART4_HOBBIES_OPTIONS.map((o) => o.id));
const SPORT_IDS = new Set(PART4_SPORTS_OPTIONS.map((o) => o.id));
const TRAVEL_IDS = new Set(PART4_TRAVEL_OPTIONS.map((o) => o.id));

export function validateSurveyV2Payload(raw: unknown): SurveyValidationResult {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errorCode: 'INVALID_SURVEY_PAYLOAD', error: 'Dữ liệu khảo sát không hợp lệ.' };
  }
  const s = raw as any;

  // Part 1
  const p1 = s.part1Work;
  if (!p1 || typeof p1 !== 'object' || !VALID_WORK_FIELDS.has(p1.field)) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART1',
      error: 'Phần 1/5: Vui lòng chọn lĩnh vực công việc hợp lệ.',
    };
  }
  if (p1.field === 'no_work_experience') {
    if (
      p1.teacherLevel !== undefined ||
      p1.currentlyWorking !== undefined ||
      p1.workExperience !== undefined ||
      p1.isManager !== undefined
    ) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART1_BRANCH',
        error: 'Phần 1/5: Không được gửi câu hỏi phụ khi chưa có kinh nghiệm làm việc.',
      };
    }
  } else {
    if (p1.field === 'teacher_educator') {
      if (!VALID_TEACHER_LEVELS.has(p1.teacherLevel)) {
        return {
          ok: false,
          errorCode: 'INVALID_SURVEY_PART1_TEACHER',
          error: 'Phần 1/5: Giáo viên cần chọn cấp giảng dạy.',
        };
      }
    } else if (p1.teacherLevel !== undefined) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART1_BRANCH',
        error: 'Phần 1/5: Chỉ nhóm Giáo viên mới có cấp giảng dạy.',
      };
    }

    if (typeof p1.currentlyWorking !== 'boolean') {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART1_WORKING',
        error: 'Phần 1/5: Vui lòng cho biết bạn có đang đi làm không.',
      };
    }

    if (p1.currentlyWorking === true) {
      if (!VALID_WORK_EXPS.has(p1.workExperience)) {
        return {
          ok: false,
          errorCode: 'INVALID_SURVEY_PART1_EXP',
          error: 'Phần 1/5: Vui lòng chọn mô tả kinh nghiệm làm việc hiện tại.',
        };
      }
      if (p1.workExperience === 'first_over_2m' || p1.workExperience === 'experienced') {
        if (typeof p1.isManager !== 'boolean') {
          return {
            ok: false,
            errorCode: 'INVALID_SURVEY_PART1_MANAGER',
            error: 'Phần 1/5: Vui lòng cho biết bạn có phải quản lý/giám sát người khác không.',
          };
        }
      } else {
        if (p1.isManager !== undefined) {
          return {
            ok: false,
            errorCode: 'INVALID_SURVEY_PART1_BRANCH',
            error: 'Phần 1/5: Không yêu cầu thông tin quản lý đối với kinh nghiệm dưới 2 tháng.',
          };
        }
      }
    } else if (p1.workExperience !== undefined || p1.isManager !== undefined) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART1_BRANCH',
        error: 'Phần 1/5: Không gửi mô tả kinh nghiệm hoặc quản lý khi chọn Không đang đi làm.',
      };
    }
  }

  // Part 2
  const p2 = s.part2Education;
  if (!p2 || typeof p2 !== 'object' || typeof p2.isStudent !== 'boolean') {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART2',
      error: 'Phần 2/5: Vui lòng chọn tình trạng đi học.',
    };
  }
  if (p2.isStudent) {
    if (!VALID_CUR_CLASSES.has(p2.currentClassType)) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART2_CLASS',
        error: 'Phần 2/5: Vui lòng chọn loại lớp bạn đang học.',
      };
    }
    if (p2.recentEducationLevel !== undefined) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART2_BRANCH',
        error: 'Phần 2/5: Lựa chọn trình độ gần nhất không phù hợp khi đang đi học.',
      };
    }
  } else {
    if (!VALID_RECENT_EDU.has(p2.recentEducationLevel)) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART2_RECENT',
        error: 'Phần 2/5: Vui lòng chọn trình độ học vấn gần nhất.',
      };
    }
    if (p2.currentClassType !== undefined) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART2_BRANCH',
        error: 'Phần 2/5: Không được chọn lớp đang học khi trả lời Không đi học.',
      };
    }
  }

  // Part 3
  if (!VALID_LIVING.has(s.part3Living)) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART3',
      error: 'Phần 3/5: Vui lòng chọn nơi ở hợp lệ.',
    };
  }

  // Part 4 (4 groups totaling >= 6 unique valid IDs across 71 choices)
  const p4 = s.part4Selections;
  if (!p4 || typeof p4 !== 'object') {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART4',
      error: 'Phần 4/5: Thiếu lựa chọn hoạt động, sở thích, thể thao và du lịch.',
    };
  }

  const dedupeValidate = (arr: unknown, allowedSet: Set<string>, groupLabel: string): string[] | null => {
    if (!Array.isArray(arr)) return null;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of arr) {
      if (typeof item !== 'string' || !allowedSet.has(item)) {
        return null;
      }
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    }
    void groupLabel;
    return out;
  };

  const activities = dedupeValidate(p4.activities, ACTIVITY_IDS, 'activities');
  const hobbies = dedupeValidate(p4.hobbies, HOBBY_IDS, 'hobbies');
  const sports = dedupeValidate(p4.sports, SPORT_IDS, 'sports');
  const travel = dedupeValidate(p4.travel, TRAVEL_IDS, 'travel');

  if (!activities || !hobbies || !sports || !travel) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART4_ENUM',
      error: 'Phần 4/5: Có lựa chọn không thuộc danh sách 71 mục hợp lệ.',
    };
  }

  if (sports.includes(PART4_NONE_SPORT_ID) && sports.length > 1) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART4_SPORTS_CONFLICT',
      error: 'Phần 4/5: Không thể chọn đồng thời môn thể thao và "Không tham gia thể thao".',
    };
  }

  const totalPart4 = activities.length + hobbies.length + sports.length + travel.length;
  if (
    activities.length === 0 ||
    hobbies.length === 0 ||
    sports.length === 0 ||
    travel.length === 0
  ) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART4_GROUP_EMPTY',
      error: 'Phần 4/5: Vui lòng chọn ít nhất 1 mục trong mỗi nhóm hoạt động, sở thích, thể thao và du lịch.',
    };
  }
  if (totalPart4 < PART4_MIN_TOTAL) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART4_MIN6',
      error: `Phần 4/5: Cần chọn ít nhất ${PART4_MIN_TOTAL} lựa chọn (hiện có ${totalPart4}).`,
    };
  }

  // Part 5 (exactly 3 unique valid concerns)
  if (!Array.isArray(s.part5Topics)) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART5',
      error: 'Phần 5/5: Vui lòng chọn đúng 3 chủ đề bạn quan tâm.',
    };
  }
  const part5Unique: Part5ConcernId[] = [];
  for (const c of s.part5Topics) {
    if (typeof c !== 'string' || !VALID_CONCERNS.has(c as Part5ConcernId)) {
      return {
        ok: false,
        errorCode: 'INVALID_SURVEY_PART5_ENUM',
        error: 'Phần 5/5: Chủ đề quan tâm không hợp lệ.',
      };
    }
    if (!part5Unique.includes(c as Part5ConcernId)) {
      part5Unique.push(c as Part5ConcernId);
    }
  }
  if (part5Unique.length !== 3) {
    return {
      ok: false,
      errorCode: 'INVALID_SURVEY_PART5_EXACT3',
      error: `Phần 5/5: Cần chọn đúng 3 chủ đề quan tâm (hiện có ${part5Unique.length}).`,
    };
  }

  // Difficulty & Timer
  const diffNum = Number(s.difficulty);
  if (!Number.isInteger(diffNum) || diffNum < 1 || diffNum > 6) {
    return {
      ok: false,
      errorCode: 'INVALID_DIFFICULTY',
      error: 'Độ khó phải là số nguyên từ 1 đến 6.',
    };
  }
  const rawTimer = s.timerSeconds;
  let normalizedTimer: 60 | 90 | 'slot_60_90_120' = 'slot_60_90_120';
  if (rawTimer === 60 || rawTimer === 90 || rawTimer === 'slot_60_90_120') {
    normalizedTimer = rawTimer;
  } else if (rawTimer !== undefined && rawTimer !== null) {
    return {
      ok: false,
      errorCode: 'INVALID_TIMER',
      error: 'Cấu hình thời lượng trả lời không hợp lệ.',
    };
  }

  return {
    ok: true,
    normalized: {
      surveyVersion: 2,
      part1Work: {
        field: p1.field,
        ...(p1.teacherLevel ? { teacherLevel: p1.teacherLevel } : {}),
        ...(typeof p1.currentlyWorking === 'boolean' ? { currentlyWorking: p1.currentlyWorking } : {}),
        ...(p1.workExperience ? { workExperience: p1.workExperience } : {}),
        ...(typeof p1.isManager === 'boolean' ? { isManager: p1.isManager } : {}),
      },
      part2Education: {
        isStudent: p2.isStudent,
        ...(p2.currentClassType ? { currentClassType: p2.currentClassType } : {}),
        ...(p2.recentEducationLevel ? { recentEducationLevel: p2.recentEducationLevel } : {}),
      },
      part3Living: s.part3Living,
      part4Selections: {
        activities,
        hobbies,
        sports,
        travel,
      },
      part5Topics: part5Unique,
      difficulty: diffNum as DifficultyLevel,
      timerSeconds: normalizedTimer,
      recentQuestionIds: Array.isArray(s.recentQuestionIds)
        ? s.recentQuestionIds.map(String).slice(0, 120)
        : undefined,
    },
  };
}

/**
 * Adapts a legacy v1 SurveyProfile (stored in old IndexedDB history or old test fixtures)
 * cleanly without mutating or corrupting historical records.
 */
export function adaptLegacySurveyProfile(survey: SurveyProfile): SurveyProfile {
  if (survey.surveyVersion === 2 && survey.part1Work && survey.part2Education && survey.part3Living) {
    return survey;
  }
  const workStatus = survey.workStatus || 'office_worker';
  const field: WorkFieldOption =
    workStatus === 'no_work'
      ? 'no_work_experience'
      : workStatus === 'business_owner' || workStatus === 'freelancer'
      ? 'home_business'
      : 'business_company';

  const livingMap: Record<LivingSituationOption, LivingHousingV2Option> = {
    alone: 'alone_house_apt',
    with_roommates: 'non_family_house_apt',
    with_family: 'family_house_apt',
    dormitory: 'school_dorm',
  };

  return {
    ...survey,
    surveyVersion: 1,
    part1Work:
      field === 'no_work_experience'
        ? { field }
        : { field, currentlyWorking: true, workExperience: 'experienced' },
    part2Education: survey.isStudent
      ? { isStudent: true, currentClassType: 'college_degree' }
      : { isStudent: false, recentEducationLevel: 'over_5_years_ago' },
    part3Living: livingMap[survey.livingSituation || 'with_family'] || 'family_house_apt',
  };
}

// ---------------------------------------------------------------------------
// MEANINGFUL SURVEY -> BANK TOPIC & CONSTRAINT MAPPING
// ---------------------------------------------------------------------------
export interface SurveyConstraints {
  isWorkingNow: boolean;
  hasWorkHistory: boolean;
  workField: WorkFieldOption;
  teacherLevel?: TeacherLevelOption;
  isStudentNow: boolean;
  participatesSports: boolean;
  hasKidsContext: boolean;
  part5Concerns: Part5ConcernId[];
}

export interface SurveyTopicMapping {
  topics: string[];
  constraints: SurveyConstraints;
  keywordHintsByTopic: Record<string, string[]>;
  forbiddenTopics: string[];
}

const SPORTS_TOPICS = [
  'WALKING',
  'SPORTS',
  'Basketball & Court Sports',
  'Soccer & Field Sports',
  'Ice & Snow Sports',
  'Golf & Greens',
  'Racket Sports',
  'Swimming & Water Sports',
  'Cycling & Bike Rides',
  'Motorcycling & Road Rides',
  'Roller Skating',
  'Horseback Riding',
  'Walking & Jogging',
  'Hiking & Mountain Trails',
  'Martial Arts',
  'Yoga & Mindfulness',
  'Fishing & Waterside Trips',
  'Exercise & Fitness',
];

const KIDS_TOPICS = [
  'Youth Sports & Family Events',
  'Family Games & Kids Activities',
  'Helping Children Study',
  'Reading with Children',
];

const CURRENT_WORK_TOPICS = [
  'WORK',
  'Workplace & Office',
  'Appointments & Scheduling',
  'Home Business & Remote Work',
  'Teaching & Education',
];

const CURRENT_STUDENT_TOPICS = [
  'EDUCATION',
  'School & University',
  'Career Skills & Training',
  'Language Learning',
];

export function mapSurveyToTopicPlan(
  survey: SurveyProfile,
  availableBankTopics: string[]
): SurveyTopicMapping {
  const normalized = adaptLegacySurveyProfile(survey);
  const availableSet = new Set(availableBankTopics);
  const chosen = new Set<string>();
  const keywordHintsByTopic: Record<string, string[]> = {};

  const addTopic = (topic: string, keywords: string[] = []) => {
    if (!availableSet.has(topic)) return;
    chosen.add(topic);
    if (keywords.length > 0) {
      keywordHintsByTopic[topic] = [
        ...(keywordHintsByTopic[topic] || []),
        ...keywords,
      ];
    }
  };

  // Part 1 constraints & mapping
  const p1 = normalized.part1Work!;
  const hasWorkHistory = p1.field !== 'no_work_experience';
  const isWorkingNow = hasWorkHistory && p1.currentlyWorking === true;

  if (isWorkingNow) {
    if (p1.field === 'business_company') {
      addTopic('WORK');
      addTopic('BANKS');
      addTopic('APPOINTMENT');
      addTopic('Workplace & Office');
      addTopic('Appointments & Scheduling');
    } else if (p1.field === 'home_business') {
      addTopic('WORK');
      addTopic('INTERNET');
      addTopic('PHONES');
      addTopic('Home Business & Remote Work');
    } else if (p1.field === 'teacher_educator') {
      addTopic('WORK', p1.teacherLevel ? [p1.teacherLevel] : []);
      addTopic('TECHNOLOGY');
      addTopic('GATHERINGS');
      addTopic('Teaching & Education', p1.teacherLevel ? [p1.teacherLevel] : []);
    }
  } else if (hasWorkHistory && p1.currentlyWorking === false) {
    addTopic('Past Work & Career');
  }

  // Part 2 constraints & mapping (NEVER ask student questions when isStudent === false)
  const p2 = normalized.part2Education!;
  const isStudentNow = p2.isStudent === true;
  if (isStudentNow) {
    if (p2.currentClassType === 'continuing_skill') {
      addTopic('TECHNOLOGY');
      addTopic('INTERNET');
      addTopic('Career Skills & Training');
    } else if (p2.currentClassType === 'language_class') {
      addTopic('PHONES');
      addTopic('OVERSEAS TRIPS');
      addTopic('Language Learning');
    } else {
      addTopic('TECHNOLOGY');
      addTopic('COFFEE SHOPS');
      addTopic('School & University');
    }
  }

  // Part 3 housing mapping
  const p3 = normalized.part3Living || 'family_house_apt';
  if (p3 === 'alone_house_apt') {
    addTopic('HOUSING');
    addTopic('FURNITURE');
    addTopic('APPOINTMENT');
    addTopic('Housing & Home');
    addTopic('Neighborhood');
  } else if (p3 === 'non_family_house_apt') {
    addTopic('HOUSING');
    addTopic('FURNITURE');
    addTopic('GATHERINGS');
    addTopic('Housing & Home');
    addTopic('Friends & People');
  } else if (p3 === 'family_house_apt') {
    addTopic('HOUSING');
    addTopic('FURNITURE');
    addTopic('GATHERINGS');
    addTopic('FOOD');
    addTopic('Housing & Home');
    addTopic('Family & Relatives');
  } else if (p3 === 'school_dorm') {
    addTopic('HOUSING');
    addTopic('FURNITURE');
    addTopic('PHONES');
    addTopic('Dormitory & Campus Living');
    addTopic('Neighborhood');
  } else if (p3 === 'military_barracks') {
    addTopic('HOUSING');
    addTopic('HEALTH');
    addTopic('TRANSPORTATION');
    addTopic('Military Barracks & Routine');
    addTopic('Daily Schedule & Discipline');
  }

  // Part 4 V2 granular options OR Legacy V1 hobbies fallback
  let participatesSports = false;
  let hasKidsContext = false;

  if (normalized.part4Selections) {
    const selectedIds = [
      ...(normalized.part4Selections.activities || []),
      ...(normalized.part4Selections.hobbies || []),
      ...(normalized.part4Selections.sports || []),
      ...(normalized.part4Selections.travel || []),
    ];

    for (const id of selectedIds) {
      const def = ALL_PART4_OPTIONS_BY_ID.get(id);
      if (!def) continue;
      if (def.involvesChildren) hasKidsContext = true;
      if (def.involvesActiveSport) participatesSports = true;
      for (const topic of def.mappedTopics) {
        addTopic(topic, def.keywords);
      }
    }
  } else if (Array.isArray(normalized.hobbies)) {
    // Legacy V1 compatibility
    for (const h of normalized.hobbies) {
      if (h === 'Exercise & Fitness') participatesSports = true;
      addTopic(h);
    }
  }

  // Build explicit forbidden topic list so Q2-10 AND even outside-survey fallback slots avoid contradictions
  const forbidden = new Set<string>();
  if (!isWorkingNow) {
    for (const t of CURRENT_WORK_TOPICS) forbidden.add(t);
  }
  if (!hasWorkHistory) {
    forbidden.add('Past Work & Career');
  }
  if (!isStudentNow) {
    for (const t of CURRENT_STUDENT_TOPICS) forbidden.add(t);
  }
  if (!participatesSports) {
    for (const t of SPORTS_TOPICS) forbidden.add(t);
  }
  if (!hasKidsContext) {
    for (const t of KIDS_TOPICS) forbidden.add(t);
  }

  // Remove any forbidden topics defensively
  for (const ft of forbidden) {
    chosen.delete(ft);
  }

  return {
    topics: Array.from(chosen),
    constraints: {
      isWorkingNow,
      hasWorkHistory,
      workField: p1.field,
      teacherLevel: p1.teacherLevel,
      isStudentNow,
      participatesSports,
      hasKidsContext,
      part5Concerns: normalized.part5Topics || [],
    },
    keywordHintsByTopic,
    forbiddenTopics: Array.from(forbidden),
  };
}

export function mapSurveyToBankTopics(
  survey: SurveyProfile,
  availableBankTopics: string[]
): string[] {
  return mapSurveyToTopicPlan(survey, availableBankTopics).topics;
}
